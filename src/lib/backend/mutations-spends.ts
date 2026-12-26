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
  isCoinSpent,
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

/**
 * Arkade transactions (claim, bounce, fallback) the operator accepts per tick run, one after the
 * other. Attempts that submit nothing do not count: the deadline bounds those.
 */
export const MAX_TX_SPENDS_PER_RUN = 8;
/** Attempts of one spend that fail in a row (at most one per tick) before `spend_failing`. */
export const FAILING_AFTER = 8;
/** Renewals in flight at the same time, each its own intent (usually in the same batch). */
export const RENEW_CONCURRENCY = 8;
/** Renewals of one merchant per run that go by expiry alone; its others wait for everyone else's. */
export const RENEWALS_PER_MERCHANT = 8;
/** Coins read at the same time to order the renewals. */
const READ_CONCURRENCY = 8;
/** `spend_attempt` rows untouched for this long are pruned: the spend is no longer listed. */
const ATTEMPT_TTL_MS = 30 * 24 * 60 * 60 * 1000;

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

const dedupe = (pending: PendingSpend[]) => {
  const unique = new Map<string, PendingSpend>();
  for (const p of pending) unique.set(spendKey(p), p);
  return [...unique.values()];
};

const spendKey = (p: Pick<PendingSpend, "action" | "coin">) => `${p.action}|${p.coin}`;

/** The items taking turns by merchant (stable: each merchant's own order is kept). */
function byTurns(items: PendingSpend[], rows: Map<string, PaymentRow>): PendingSpend[] {
  const taken = new Map<string, number>();
  return items
    .map((p) => {
      const merchant = rows.get(p.paymentId)?.merchantPubkey ?? "";
      const turn = taken.get(merchant) ?? 0;
      taken.set(merchant, turn + 1);
      return { p, turn };
    })
    .sort((a, b) => a.turn - b.turn)
    .map(({ p }) => p);
}

/**
 * The order spends are attempted in, so that none can hold the others back. Three queues, taken
 * two, one and one at a time: settlements (`fallback`, then `claim`) never attempted, by turns
 * between merchants; settlements attempted before, the least recent first; and bounces (which
 * cost an attacker only dust), new ones first.
 */
function fairOrder(
  txs: PendingSpend[],
  rows: Map<string, PaymentRow>,
  lastAttempts: Map<string, Date>
): PendingSpend[] {
  const last = (p: PendingSpend) => lastAttempts.get(spendKey(p))?.getTime();
  const isNew = (p: PendingSpend) => last(p) === undefined;
  const news = (list: PendingSpend[]) => byTurns(list.filter(isNew), rows);
  const retries = (list: PendingSpend[]) =>
    list.filter((p) => !isNew(p)).sort((a, b) => last(a)! - last(b)!);
  const sorted = [...txs].sort((a, b) => TX_ORDER.indexOf(a.action) - TX_ORDER.indexOf(b.action));
  const settlements = sorted.filter((p) => p.action !== "bounce");
  const bounces = sorted.filter((p) => p.action === "bounce");

  const queues: [PendingSpend[], number][] = [
    [news(settlements), 2],
    [retries(settlements), 1],
    [[...news(bounces), ...retries(bounces)], 1],
  ];
  const order: PendingSpend[] = [];
  for (let at = 0; order.length < txs.length; at++) {
    for (const [queue, share] of queues) order.push(...queue.slice(at * share, (at + 1) * share));
  }
  return order;
}

/** When each spend was last attempted. Unknown (a database error): every spend counts as new. */
async function readLastAttempts(txs: PendingSpend[]): Promise<Map<string, Date>> {
  if (txs.length === 0) return new Map();
  try {
    const rows = await db.spendAttempt.findMany({
      where: { paymentId: { in: [...new Set(txs.map((p) => p.paymentId))] } },
      select: { action: true, coin: true, lastAttemptAt: true },
    });
    return new Map(rows.map((r) => [`${r.action}|${r.coin}`, r.lastAttemptAt]));
  } catch (error) {
    console.error("[spends] cannot read the attempts", error);
    return new Map();
  }
}

/**
 * Record that `p` is about to be attempted, counted as failed until {@link recordSuccess}: a run
 * killed in the middle of a spend also loses its turn. Returns the failures in a row, this one
 * included (0 when it cannot be recorded).
 */
async function recordAttempt(p: PendingSpend): Promise<number> {
  const { action, coin, paymentId } = p;
  const lastAttemptAt = new Date();
  try {
    const row = await db.spendAttempt.upsert({
      where: { action_coin: { action, coin } },
      create: { action, coin, paymentId, failures: 1, lastAttemptAt },
      update: { failures: { increment: 1 }, lastAttemptAt },
    });
    return row.failures;
  } catch (error) {
    console.error("[spends] cannot record the attempt", paymentId, coin, error);
    return 0;
  }
}

async function recordSuccess({ action, coin }: PendingSpend): Promise<void> {
  await db.spendAttempt
    .updateMany({ where: { action, coin }, data: { failures: 0 } })
    .catch((error) => console.error("[spends] cannot record the success", coin, error));
}

async function pruneAttempts(): Promise<void> {
  await db.spendAttempt
    .deleteMany({ where: { lastAttemptAt: { lt: new Date(Date.now() - ATTEMPT_TTL_MS) } } })
    .catch((error) => console.error("[spends] cannot prune the attempts", error));
}

type PaymentRow = {
  id: string;
  merchantPubkey: string;
  coinOutpoint: string | null;
  vtxoExpiresAt: Date | null;
  params: PaymentParams;
  openScript: string;
  disputeScript: string;
  artifacts: SpendArtifacts;
};

/**
 * The tick's part: submit the `claim`, `bounce` and `fallback` spends due, one by one in
 * {@link fairOrder}, until {@link MAX_TX_SPENDS_PER_RUN} were submitted, none started past
 * `deadline` (epoch ms). Duplicates in `pending` are merged; `renew` entries are left to
 * {@link renewPending}. A spend that failed {@link FAILING_AFTER} times in a row flags its payment
 * `spend_failing` and is still retried in its turn.
 */
export async function submitPendingSpends(
  pending: PendingSpend[],
  options: { deadline: number; ports?: SpendPorts }
): Promise<{ results: SpendResult[] }> {
  const ports = options.ports ?? operatorPorts();
  const { deadline } = options;
  const txs = dedupe(pending).filter((p) => p.action !== "renew");
  const rows = await loadPayments([...new Set(txs.map((p) => p.paymentId))]);
  const order = fairOrder(txs, rows, await readLastAttempts(txs));
  const signal = AbortSignal.timeout(Math.max(0, deadline - Date.now()));
  const results: SpendResult[] = [];
  let submitted = 0;
  for (const p of order) {
    if (Date.now() >= deadline || submitted >= MAX_TX_SPENDS_PER_RUN) {
      results.push({ ...p, outcome: "deferred" });
      continue;
    }
    const failures = rows.has(p.paymentId) ? await recordAttempt(p) : 0;
    const result = await attempt(p, rows, ports, signal);
    results.push(result);
    if (result.outcome === "submitted") submitted++;
    if (result.outcome === "submitted" || result.outcome === "duplicate") await recordSuccess(p);
    // A refused spend has its own flag (`unspendable`), set at once.
    else if (failures >= FAILING_AFTER && result.outcome !== "refused") {
      await flag(p.paymentId, "spend_failing");
    }
  }
  await pruneAttempts();
  // Results in the order spends were attempted, deferred ones in place.
  return { results };
}

/** Why a coin cannot be renewed as the indexer reports it now, or null. */
type Hold = (p: PendingSpend, coin: SpendCoin) => string | null;

/**
 * The renewals, nearest expiry first, from each coin as the indexer reports it now (or, when it
 * cannot be read, the expiry the watcher stored). A merchant's renewals beyond
 * {@link RENEWALS_PER_MERCHANT} come after everyone else's; those that will not go (spent, swept,
 * expired, held) come last and do not count toward that share.
 */
async function renewalOrder(
  renewals: PendingSpend[],
  rows: Map<string, PaymentRow>,
  ports: SpendPorts,
  hold: Hold,
  deadline: number
): Promise<PendingSpend[]> {
  const now = Date.now();
  // Never more than a quarter of the time left on reading.
  const readBy = now + (deadline - now) / 4;
  const expiry = new Map<PendingSpend, number>();
  const queue = [...renewals];
  const reader = async () => {
    for (let p = queue.shift(); p; p = queue.shift()) {
      const row = rows.get(p.paymentId);
      const stored = p.coin === row?.coinOutpoint ? row.vtxoExpiresAt?.getTime() : undefined;
      try {
        if (Date.now() >= readBy) {
          expiry.set(p, stored ?? Infinity);
          continue;
        }
        const coin = await ports.getCoin(p.coin);
        const goes =
          coin && !isCoinSpent(coin) && !coin.isSwept && !hold(p, coin)
            ? (coin.expiresAt?.getTime() ?? Infinity)
            : NaN;
        expiry.set(p, goes <= Date.now() ? NaN : goes);
      } catch (error) {
        console.warn("[spends] cannot read a coin to renew", p.paymentId, p.coin, error);
        expiry.set(p, stored ?? Infinity);
      }
    }
  };
  await Promise.all(Array.from({ length: READ_CONCURRENCY }, reader));

  const goes = renewals
    .filter((p) => !Number.isNaN(expiry.get(p)!))
    .sort((a, b) =>
      expiry.get(a)! < expiry.get(b)! ? -1 : expiry.get(a)! > expiry.get(b)! ? 1 : 0
    );
  const taken = new Map<string, number>();
  const share: PendingSpend[] = [];
  const beyond: PendingSpend[] = [];
  for (const p of goes) {
    const merchant = rows.get(p.paymentId)?.merchantPubkey ?? "";
    const count = (taken.get(merchant) ?? 0) + 1;
    taken.set(merchant, count);
    (count <= RENEWALS_PER_MERCHANT ? share : beyond).push(p);
  }
  return [...share, ...beyond, ...renewals.filter((p) => Number.isNaN(expiry.get(p)!))];
}

/**
 * The renew route's part: renew each coin listed for `renew` in {@link renewalOrder}, one intent
 * per coin, at most {@link RENEW_CONCURRENCY} in flight (each waits for a batch), none started past
 * `deadline`; those in flight are aborted at the deadline (the SDK deletes an intent aborted before
 * the batch's forfeits, and finishes one already forfeiting). Results come in the listed order.
 *
 * Intents of one keyless client do not interfere: each has its own signing session, event stream
 * and abort controller (SDK 0.5.20, `renewProgramContractOutputs`). Two coins of the **same
 * payment** are never in flight together: renewed in one commitment, the watcher might not tell
 * them apart (`ambiguous_renewal`).
 *
 * A coin the tick is also spending (`claim`, `bounce`, `fallback` listed) is held (`skipped`)
 * unless it is less than {@link RENEW_OVERDUE_MS} from expiry, so the two do not race for it while
 * there is time.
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
  const hold: Hold = (p, coin) =>
    spentByTick.has(p.coin) &&
    (!coin.expiresAt || coin.expiresAt.getTime() - Date.now() >= RENEW_OVERDUE_MS)
      ? "the tick is spending this coin"
      : null;
  const queue =
    Date.now() < deadline ? await renewalOrder(renewals, rows, ports, hold, deadline) : [];
  const done = new Map<string, SpendResult>();
  /** By payment: at most one renewal each. */
  const inFlight = new Map<string, Promise<void>>();
  while (queue.length > 0 && Date.now() < deadline) {
    const next =
      inFlight.size < RENEW_CONCURRENCY ? queue.findIndex((p) => !inFlight.has(p.paymentId)) : -1;
    if (next < 0) {
      await Promise.race(inFlight.values());
      continue;
    }
    const [p] = queue.splice(next, 1);
    const signal = AbortSignal.timeout(Math.max(0, deadline - Date.now()));
    inFlight.set(
      p.paymentId,
      attempt(p, rows, ports, signal, (coin) => hold(p, coin)).then((result) => {
        done.set(p.coin, result);
        inFlight.delete(p.paymentId);
      })
    );
  }
  await Promise.all(inFlight.values());
  return { results: renewals.map((p) => done.get(p.coin) ?? { ...p, outcome: "deferred" }) };
}

async function loadPayments(ids: string[]): Promise<Map<string, PaymentRow>> {
  const rows = await db.payment.findMany({
    where: { id: { in: ids } },
    select: {
      id: true,
      merchantPubkey: true,
      coinOutpoint: true,
      vtxoExpiresAt: true,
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
        merchantPubkey: row.merchantPubkey,
        coinOutpoint: row.coinOutpoint,
        vtxoExpiresAt: row.vtxoExpiresAt,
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

async function flag(paymentId: string, name: "renew_fee" | "unspendable" | "spend_failing") {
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
    if (!coin || isCoinSpent(coin)) return result("duplicate", { detail: "coin spent or gone" });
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
