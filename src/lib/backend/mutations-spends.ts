import "server-only";

import type { Arkade } from "@arkade-os/sdk";
import { db } from "@/db";
import { addressToScript } from "@/lib/ark/address";
import { addFlags, type PendingSpend } from "@/lib/backend/mutations-sync";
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

// The tick's keyless spends (docs/lifecycle.md): the `claim`, `bounce`, `fallback` and `renew`
// the watcher listed (`PendingSpend`), built from the payment's stored contract and submitted with
// no key. What a spend did is not recorded here: the next sync sees it on the indexer and
// classifies it (Task 2.7). Every spend is isolated: an error is logged and reported, never thrown.

/** Arkade transactions (claim, bounce, fallback) submitted per run, one after the other. */
export const MAX_TX_SPENDS_PER_RUN = 8;
/** Renewals per run, one intent each, concurrently (each waits for a batch). */
export const MAX_RENEWALS_PER_RUN = 5;

export type SpendOutcome =
  /** Accepted by the operator: an Arkade transaction, or a renewal's commitment. */
  | "submitted"
  /** The coin was already spent or is gone (another run, or anyone, submitted first). */
  | "duplicate"
  /** Not spendable now: swept, past its expiry, or renewed by another spend of this run. */
  | "skipped"
  /** The payment's contract would refuse it, or a rule forbids it: never submitted. */
  | "refused"
  /** The operator charges for the renewal (flag `renew_fee`): not renewed. */
  | "renew_fee"
  /** The operator or the network failed: retried by a later run. */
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

type PaymentRow = {
  id: string;
  coinOutpoint: string | null;
  params: PaymentParams;
  openScript: string;
  disputeScript: string;
  artifacts: SpendArtifacts;
};

/**
 * Submit the keyless spends due, within `deadline` (epoch ms) and the per-run caps. Duplicates
 * in `pending` are merged. A coin with a `claim`, `bounce` or `fallback` listed is renewed only
 * when that spend did not go through. Renewals start first (they wait for a batch, aborted at the
 * deadline), then the Arkade transactions run one by one.
 */
export async function submitPendingSpends(
  pending: PendingSpend[],
  options: { deadline: number; ports?: SpendPorts }
): Promise<{ results: SpendResult[] }> {
  const ports = options.ports ?? operatorPorts();
  const { deadline } = options;
  const unique = new Map<string, PendingSpend>();
  for (const p of pending) unique.set(`${p.action}|${p.coin}`, p);
  const all = [...unique.values()];
  const txs = all
    .filter((p) => p.action !== "renew")
    .sort((a, b) => TX_ORDER.indexOf(a.action) - TX_ORDER.indexOf(b.action));
  const spentByTx = new Set(txs.map((p) => p.coin));
  const renewals = all.filter((p) => p.action === "renew");

  const rows = await loadPayments([...new Set(all.map((p) => p.paymentId))]);
  const results = new Map<PendingSpend, SpendResult>();
  const signal = AbortSignal.timeout(Math.max(0, deadline - Date.now()));
  let renewing = 0;
  const running: Promise<void>[] = [];
  const renew = (p: PendingSpend) => {
    if (Date.now() >= deadline || renewing >= MAX_RENEWALS_PER_RUN) {
      results.set(p, { ...p, outcome: "deferred" });
      return;
    }
    renewing++;
    running.push(attempt(p, rows, ports, signal).then((r) => void results.set(p, r)));
  };

  for (const p of renewals) if (!spentByTx.has(p.coin)) renew(p);

  let sent = 0;
  for (const p of txs) {
    if (Date.now() >= deadline || sent >= MAX_TX_SPENDS_PER_RUN) {
      results.set(p, { ...p, outcome: "deferred" });
      continue;
    }
    sent++;
    results.set(p, await attempt(p, rows, ports, signal));
  }

  // A coin whose own spend went through (or was already spent) needs no renewal.
  const settled = new Set(
    txs
      .filter((p) => ["submitted", "duplicate"].includes(results.get(p)!.outcome))
      .map((p) => p.coin)
  );
  for (const p of renewals) {
    if (!spentByTx.has(p.coin)) continue;
    if (settled.has(p.coin)) {
      results.set(p, { ...p, outcome: "skipped", detail: "spent by this run" });
    } else {
      renew(p);
    }
  }
  await Promise.all(running);
  return { results: [...txs, ...renewals].map((p) => results.get(p)!) };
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

/** One spend, start to end. Never throws. */
async function attempt(
  p: PendingSpend,
  rows: Map<string, PaymentRow>,
  ports: SpendPorts,
  signal: AbortSignal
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
    const at: ContractName | null =
      coin.script === row.openScript
        ? "open"
        : coin.script === row.disputeScript
          ? "disputed"
          : null;
    if (!at) return result("refused", { detail: "coin not at the payment's scripts" });

    const spend = buildSpend(p.action, { params: row.params, vtxo: coin, at });
    const outcome = await ports.submit(spend, { artifacts: row.artifacts, signal });
    if (outcome.kind === "duplicate") return result("duplicate", { detail: outcome.reason });
    console.info("[spends]", p.action, p.paymentId, p.coin, "→", outcome.txid);
    return result("submitted", { txid: outcome.txid });
  } catch (error) {
    if (error instanceof SpendRefusedError) {
      console.warn("[spends] refused", p.paymentId, p.coin, error.message);
      return result("refused", { detail: error.message });
    }
    if (error instanceof RenewFeeError) {
      console.warn("[spends] renewal charged", p.paymentId, p.coin, error.message);
      await addFlags(p.paymentId, ["renew_fee"]).catch((e) =>
        console.error("[spends] cannot flag renew_fee", p.paymentId, e)
      );
      return result("renew_fee", { detail: error.message });
    }
    console.error("[spends] failed", p.action, p.paymentId, p.coin, error);
    return result("failed", { detail: error instanceof Error ? error.message : String(error) });
  }
}
