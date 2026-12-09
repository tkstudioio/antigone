import "server-only";

import type { Arkade } from "@arkade-os/sdk";
import { db } from "@/db";
import { addressToScript } from "@/lib/ark/address";
import { RENEW_OVERDUE_MS, addFlags, type PendingSpend } from "@/lib/backend/mutations-sync";
import { config } from "@/lib/config";
import type { PaymentParams } from "@/lib/contract/params";
import {
  RenewFeeError,
  SpendRefusedError,
  buildSpend,
  connectSpendClient,
  submitUnsigned,
  type ContractName,
  type SpendArtifacts,
  type SpendCoin,
  type SubmitOutcome,
  type UnsignedSpend,
} from "@/lib/contract/spend";

// The keyless spends the watcher listed (`PendingSpend`, docs/lifecycle.md), built from the
// payment's stored contract and submitted with no key: `claim`, `bounce` and `fallback` by the tick
// (`submitPendingSpends`), `renew` by the renew route (`renewPending`, R-P2-31). What a spend did is
// not recorded here: the next sync sees it on the indexer and classifies it (Task 2.7). Every spend
// is isolated: an error is logged and reported, never thrown.

/** Arkade transactions (claim, bounce, fallback) submitted per tick run, one after the other. */
export const MAX_TX_SPENDS_PER_RUN = 8;

export type SpendOutcome =
  /** Accepted by the operator: an Arkade transaction, or a renewal's commitment. */
  | "submitted"
  /** The coin was already spent or is gone (another run, or anyone, submitted first). */
  | "duplicate"
  /** Not spendable now: swept, past its expiry, or (renewal) held for the tick's own spend. */
  | "skipped"
  /** The payment's contract would refuse it, or a rule forbids it: never submitted. */
  | "refused"
  /** The operator charges for the renewal (flag `renew_fee`): not renewed. */
  | "renew_fee"
  /** The operator or the network failed, or the renewal was aborted at the deadline. */
  | "failed"
  /** Not attempted in this run (cap or deadline): a later run lists it again. */
  | "deferred";

export type SpendResult = PendingSpend & { outcome: SpendOutcome; txid?: string; detail?: string };

/** The two network boundaries: the indexer's view of a coin and the operator's submission. */
export type SpendPorts = {
  /** The coin as the indexer reports it now ("txid:vout"), or null when it does not know it. */
  getCoin(outpoint: string): Promise<SpendCoin | null>;
  submit(
    spend: UnsignedSpend,
    options: { artifacts: SpendArtifacts; signal: AbortSignal }
  ): Promise<SubmitOutcome>;
};

/** Ports over one `Arkade` client with no identity, connected on first use. */
export function operatorPorts(connect: () => Promise<Arkade> = defaultConnect): SpendPorts {
  let client: Promise<Arkade> | undefined;
  const get = () => (client ??= connect());
  return {
    async getCoin(outpoint) {
      const [txid, vout] = outpoint.split(":");
      const { indexer } = await get();
      if (!indexer) throw new Error("the Arkade client has no indexer");
      const { vtxos } = await indexer.getVtxos({ outpoints: [{ txid, vout: Number(vout) }] });
      return vtxos.find((c) => c.txid === txid && c.vout === Number(vout)) ?? null;
    },
    async submit(spend, { artifacts, signal }) {
      return submitUnsigned(spend, { client: await get(), artifacts, signal });
    },
  };
}

const defaultConnect = () => connectSpendClient({ network: config.network });

const TX_ORDER: PendingSpend["action"][] = ["fallback", "claim", "bounce"];

const isSpent = (c: SpendCoin) =>
  Boolean(c.isSpent || c.spentBy || c.arkTxId || c.settledBy || c.isUnrolled);

const dedupe = (pending: PendingSpend[]) => {
  const unique = new Map<string, PendingSpend>();
  for (const p of pending) unique.set(`${p.action}|${p.coin}`, p);
  return [...unique.values()];
};

type PaymentRow = {
  id: string;
  coinOutpoint: string | null;
  params: PaymentParams;
  openScript: string;
  disputeScript: string;
  artifacts: SpendArtifacts;
};

/**
 * The tick's part: submit the `claim`, `bounce` and `fallback` spends due, one by one
 * (`fallback` → `claim` → `bounce`), at most {@link MAX_TX_SPENDS_PER_RUN}, none started past
 * `deadline` (epoch ms). Duplicates in `pending` are merged; `renew` entries are left to
 * {@link renewPending}.
 */
export async function submitPendingSpends(
  pending: PendingSpend[],
  options: { deadline: number; ports?: SpendPorts }
): Promise<{ results: SpendResult[] }> {
  const ports = options.ports ?? operatorPorts();
  const { deadline } = options;
  const txs = dedupe(pending)
    .filter((p) => p.action !== "renew")
    .sort((a, b) => TX_ORDER.indexOf(a.action) - TX_ORDER.indexOf(b.action));
  const rows = await loadPayments([...new Set(txs.map((p) => p.paymentId))]);
  const signal = AbortSignal.timeout(Math.max(0, deadline - Date.now()));
  const results: SpendResult[] = [];
  for (const p of txs) {
    if (Date.now() >= deadline || results.length >= MAX_TX_SPENDS_PER_RUN) {
      results.push({ ...p, outcome: "deferred" });
      continue;
    }
    results.push(await attempt(p, rows, ports, signal));
  }
  // Results in the order spends were attempted, deferred ones in place.
  return { results };
}

/**
 * The renew route's part: renew each coin listed for `renew`, one intent per coin and **one at a
 * time** (each waits for a batch), none started past `deadline`; the one in flight is aborted at
 * the deadline (the SDK deletes an intent aborted before the batch's forfeits, and finishes one
 * already forfeiting). A coin the tick is also spending (`claim`, `bounce`, `fallback` listed) is
 * held (`skipped`) unless it is less than {@link RENEW_OVERDUE_MS} from expiry, so the two do not
 * race for it while there is time.
 */
export async function renewPending(
  pending: PendingSpend[],
  options: { deadline: number; ports?: SpendPorts }
): Promise<{ results: SpendResult[] }> {
  const ports = options.ports ?? operatorPorts();
  const { deadline } = options;
  const all = dedupe(pending);
  const spentByTick = new Set(all.filter((p) => p.action !== "renew").map((p) => p.coin));
  const renewals = all.filter((p) => p.action === "renew");
  const rows = await loadPayments([...new Set(renewals.map((p) => p.paymentId))]);
  const results: SpendResult[] = [];
  for (const p of renewals) {
    if (Date.now() >= deadline) {
      results.push({ ...p, outcome: "deferred" });
      continue;
    }
    const signal = AbortSignal.timeout(Math.max(0, deadline - Date.now()));
    const hold = spentByTick.has(p.coin)
      ? (coin: SpendCoin) =>
          !coin.expiresAt || coin.expiresAt.getTime() - Date.now() >= RENEW_OVERDUE_MS
            ? "the tick is spending this coin"
            : null
      : undefined;
    results.push(await attempt(p, rows, ports, signal, hold));
  }
  return { results };
}

async function loadPayments(ids: string[]): Promise<Map<string, PaymentRow>> {
  const rows = await db.payment.findMany({
    where: { id: { in: ids } },
    select: {
      id: true,
      coinOutpoint: true,
      contractAddress: true,
      contractParams: true,
      disputeScript: true,
      artifact: true,
      disputedArtifact: true,
    },
  });
  const map = new Map<string, PaymentRow>();
  for (const row of rows) {
    if (!row.contractAddress || !row.contractParams || !row.disputeScript) continue;
    try {
      map.set(row.id, {
        id: row.id,
        coinOutpoint: row.coinOutpoint,
        params: JSON.parse(row.contractParams) as PaymentParams,
        openScript: addressToScript(row.contractAddress),
        disputeScript: row.disputeScript,
        artifacts: { artifact: row.artifact, disputedArtifact: row.disputedArtifact },
      });
    } catch (error) {
      console.error("[spends] unreadable contract", row.id, error);
    }
  }
  return map;
}

async function flag(paymentId: string, name: "renew_fee" | "unspendable") {
  await addFlags(paymentId, [name]).catch((e) =>
    console.error(`[spends] cannot flag ${name}`, paymentId, e)
  );
}

/**
 * One spend, start to end. Never throws. `hold` may name a reason not to spend the coin as the
 * indexer reports it now (`skipped`).
 */
async function attempt(
  p: PendingSpend,
  rows: Map<string, PaymentRow>,
  ports: SpendPorts,
  signal: AbortSignal,
  hold?: (coin: SpendCoin) => string | null
): Promise<SpendResult> {
  const result = (outcome: SpendOutcome, extra: Partial<SpendResult> = {}): SpendResult => ({
    ...p,
    outcome,
    ...extra,
  });
  try {
    const row = rows.get(p.paymentId);
    if (!row) return result("refused", { detail: "no stored contract" });
    // Task 2.7's rule, enforced again: the payment's own coin is never bounced.
    if (p.action === "bounce" && p.coin === row.coinOutpoint) {
      return result("refused", { detail: "the payment's own coin" });
    }
    const coin = await ports.getCoin(p.coin);
    if (!coin || isSpent(coin)) return result("duplicate", { detail: "coin spent or gone" });
    if (coin.isSwept) return result("skipped", { detail: "swept" });
    if (coin.expiresAt && coin.expiresAt.getTime() <= Date.now()) {
      return result("skipped", { detail: "expired" });
    }
    const held = hold?.(coin);
    if (held) return result("skipped", { detail: held });
    const at: ContractName | null =
      coin.script === row.openScript
        ? "open"
        : coin.script === row.disputeScript
          ? "disputed"
          : null;
    if (!at) return result("refused", { detail: "coin not at the payment's scripts" });

    const spend = buildSpend(p.action, { params: row.params, vtxo: coin, at });
    const outcome = await ports.submit(spend, { artifacts: row.artifacts, signal });
    if (outcome.kind === "duplicate") {
      // Logged so that a change in the operator's wording shows up (isDuplicateSpendError).
      console.info("[spends] duplicate", p.action, p.paymentId, p.coin, outcome.reason);
      return result("duplicate", { detail: outcome.reason });
    }
    console.info("[spends]", p.action, p.paymentId, p.coin, "→", outcome.txid);
    return result("submitted", { txid: outcome.txid });
  } catch (error) {
    if (error instanceof SpendRefusedError) {
      // The builder (or assembly) refuses it: it would be refused on every run, so say so.
      console.warn("[spends] refused", p.paymentId, p.coin, error.message);
      await flag(p.paymentId, "unspendable");
      return result("refused", { detail: error.message });
    }
    if (error instanceof RenewFeeError) {
      console.warn("[spends] renewal charged", p.paymentId, p.coin, error.message);
      await flag(p.paymentId, "renew_fee");
      return result("renew_fee", { detail: error.message });
    }
    const message = error instanceof Error ? error.message : String(error);
    if (signal.aborted) {
      console.warn("[spends] aborted at the deadline", p.action, p.paymentId, p.coin);
      return result("failed", { detail: `aborted at the deadline: ${message}` });
    }
    console.error("[spends] failed", p.action, p.paymentId, p.coin, error);
    return result("failed", { detail: message });
  }
}
