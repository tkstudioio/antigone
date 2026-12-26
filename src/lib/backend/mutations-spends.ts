import "server-only";

import { isRetryableProviderError, type Arkade } from "@arkade-os/sdk";
import { db } from "@/db";
import { addressToScript } from "@/lib/ark/address";
import {
  INDEXER_TIMEOUT_MS,
  RENEW_OVERDUE_MS,
  addFlags,
  type PendingSpend,
} from "@/lib/backend/mutations-sync";
import { config } from "@/lib/config";
import type { PaymentParams } from "@/lib/contract/params";
import {
  CoinBusyError,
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
import { abortable, within } from "@/lib/within";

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
/** How long one of them may take before the next one starts (~1 s on mutinynet). */
export const SPEND_TIMEOUT_MS = 15_000;
/** How long after its time a spend that does not react to its abort is still waited for. */
const SPEND_GRACE_MS = 2_000;
/** Attempts of one spend that fail in a row (at most one per tick) before `spend_failing`. */
export const FAILING_AFTER = 8;
/** Payments refused in one run, with no spend accepted, that point at the operator, not at them. */
const OUTAGE_PAYMENTS = 3;
/** Renewals in flight at the same time, each its own intent (usually in the same batch). */
export const RENEW_CONCURRENCY = 8;
/**
 * Renewals of one merchant per run that go by expiry alone; its others wait for everyone else's.
 * Below {@link RENEW_CONCURRENCY}, so one merchant's coins cannot hold every slot from the start.
 */
export const RENEWALS_PER_MERCHANT = 4;
/** How long one renewal may take before it is aborted: a batch takes 14–61 s on mutinynet. */
export const RENEW_TIMEOUT_MS = 90_000;
/**
 * How long after its abort a renewal is still waited for (the SDK finishes one already
 * forfeiting). With RENEW_BUDGET_MS (240 s) it stays within the route's `maxDuration`, 300 s.
 */
const RENEW_GRACE_MS = 30_000;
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
  /** Registered in a renewal that has not finished: neither spent nor renewed, so not done. */
  | "busy"
  /** The operator charges for the renewal (flag `renew_fee`): not renewed. */
  | "renew_fee"
  /** The operator or the network failed, or the renewal was aborted out of time. */
  | "failed"
  /** Not attempted in this run (cap or deadline): a later run lists it again. */
  | "deferred";

export type SpendResult = PendingSpend & {
  outcome: SpendOutcome;
  txid?: string;
  detail?: string;
  /** With `failed`: the operator, the indexer or the database was out of reach, or time was up. It
   * says nothing about this spend, so it does not count as one of its failures. */
  unavailable?: true;
};

/** The two network boundaries: the indexer's view of a coin and the operator's submission. */
export type SpendPorts = {
  /** The coin as the indexer reports it now ("txid:vout"), or null when it does not know it. */
  getCoin(outpoint: string): Promise<SpendCoin | null>;
  submit(
    spend: UnsignedSpend,
    options: { artifacts: SpendArtifacts; signal: AbortSignal }
  ): Promise<SubmitOutcome>;
};

/** The coin as the indexer reports it now, or an error when it does not answer in time. */
const readCoin = (ports: SpendPorts, coin: string, signal?: AbortSignal) =>
  abortable(
    ports.getCoin(coin),
    AbortSignal.any([AbortSignal.timeout(INDEXER_TIMEOUT_MS), ...(signal ? [signal] : [])])
  );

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

/** The queues merged: `share` items of each at a time, in turn, until all are empty. */
function interleave<T>(...queues: { items: T[]; share: number }[]): T[] {
  const total = queues.reduce((n, { items }) => n + items.length, 0);
  const order: T[] = [];
  for (let at = 0; order.length < total; at++) {
    for (const { items, share } of queues) order.push(...items.slice(at * share, (at + 1) * share));
  }
  return order;
}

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
 * between merchants (each merchant's longest due first); settlements attempted before, the least recent first; and bounces (which
 * cost an attacker only dust), a new one and a retried one in turn: an unfunded coin is never
 * renewed, so its bounce cannot wait forever.
 */
function fairOrder(
  txs: PendingSpend[],
  rows: Map<string, PaymentRow>,
  attempts: Map<string, Attempt>
): PendingSpend[] {
  const last = (p: PendingSpend) => attempts.get(spendKey(p))?.lastAttemptAt.getTime();
  const isNew = (p: PendingSpend) => last(p) === undefined;
  const news = (list: PendingSpend[]) => byTurns(list.filter(isNew), rows);
  const retries = (list: PendingSpend[]) =>
    list.filter((p) => !isNew(p)).sort((a, b) => last(a)! - last(b)!);
  const dueSince = (p: PendingSpend) => {
    const row = rows.get(p.paymentId);
    return (p.action === "fallback" ? row?.arbitrateBy : row?.claimAt)?.getTime() ?? 0;
  };
  const sorted = [...txs].sort(
    (a, b) => TX_ORDER.indexOf(a.action) - TX_ORDER.indexOf(b.action) || dueSince(a) - dueSince(b)
  );
  const settlements = sorted.filter((p) => p.action !== "bounce");
  const bounces = sorted.filter((p) => p.action === "bounce");

  return interleave(
    { items: news(settlements), share: 2 },
    { items: retries(settlements), share: 1 },
    {
      items: interleave({ items: news(bounces), share: 1 }, { items: retries(bounces), share: 1 }),
      share: 1,
    }
  );
}

type Attempt = { lastAttemptAt: Date; failures: number };

/** The attempts recorded so far. Unknown (a database error): every spend counts as new. */
async function readAttempts(spends: PendingSpend[]): Promise<Map<string, Attempt>> {
  if (spends.length === 0) return new Map();
  try {
    const rows = await db.spendAttempt.findMany({
      where: { paymentId: { in: [...new Set(spends.map((p) => p.paymentId))] } },
      select: { action: true, coin: true, lastAttemptAt: true, failures: true },
    });
    return new Map(rows.map((r) => [`${r.action}|${r.coin}`, r]));
  } catch (error) {
    console.error("[spends] cannot read the attempts", error);
    return new Map();
  }
}

/** Record that `p` is about to be attempted: even a run killed in the middle of it uses its turn. */
async function recordAttempt({ action, coin, paymentId }: PendingSpend): Promise<void> {
  const lastAttemptAt = new Date();
  await db.spendAttempt
    .upsert({
      where: { action_coin: { action, coin } },
      create: { action, coin, paymentId, lastAttemptAt },
      update: { lastAttemptAt },
    })
    .catch((error) => console.error("[spends] cannot record the attempt", paymentId, coin, error));
}

/** One more failure in a row. Returns how many (0 when it cannot be recorded). */
async function recordFailure({ action, coin }: PendingSpend): Promise<number> {
  try {
    const { failures } = await db.spendAttempt.update({
      where: { action_coin: { action, coin } },
      data: { failures: { increment: 1 } },
      select: { failures: true },
    });
    return failures;
  } catch (error) {
    console.error("[spends] cannot record the failure", coin, error);
    return 0;
  }
}

async function recordSuccess({ action, coin }: PendingSpend): Promise<void> {
  await db.spendAttempt
    .updateMany({ where: { action, coin }, data: { failures: 0 } })
    .catch((error) => console.error("[spends] cannot record the success", coin, error));
}

/**
 * Count the failures of a tick's spends, and flag those failing for too long. A failure is the
 * spend's own when its coin cannot be spent any more (`skipped`) or the operator refused it
 * (`failed`, not `unavailable`); but when the operator refused {@link OUTAGE_PAYMENTS} payments or
 * more and accepted none, the operator is what failed, and those refusals count against nobody. A
 * coin held by a renewal (`busy`) counts, and is no sign of an outage: one run is a renewal passing by,
 * {@link FAILING_AFTER} in a row are an abandoned one, which a person must know about. A `refused` spend has its own flag (`unspendable`), set at once.
 */
async function countFailures(results: SpendResult[]): Promise<void> {
  const refusals = results.filter((r) => r.outcome === "failed" && !r.unavailable);
  const operatorDown =
    !results.some((r) => r.outcome === "submitted") &&
    new Set(refusals.map((r) => r.paymentId)).size >= OUTAGE_PAYMENTS;
  if (operatorDown) console.error("[spends] the operator refused every spend of this run");
  const own = [
    ...results.filter((r) => r.outcome === "skipped" || r.outcome === "busy"),
    ...(operatorDown ? [] : refusals),
  ];
  for (const r of own) {
    if ((await recordFailure(r)) >= FAILING_AFTER) await flag(r.paymentId, "spend_failing");
  }
}

async function pruneAttempts(): Promise<void> {
  await db.spendAttempt
    .deleteMany({ where: { lastAttemptAt: { lt: new Date(Date.now() - ATTEMPT_TTL_MS) } } })
    .catch((error) => console.error("[spends] cannot prune the attempts", error));
}

/** What ordering the spends needs of a payment. */
type PaymentRow = {
  id: string;
  merchantPubkey: string;
  coinOutpoint: string | null;
  vtxoExpiresAt: Date | null;
  claimAt: Date | null;
  arbitrateBy: Date | null;
};

/** What building a spend needs of a payment (~65 KB with the artifacts: read per attempt). */
type StoredContract = {
  params: PaymentParams;
  openScript: string;
  disputeScript: string;
  artifacts: SpendArtifacts;
};

/**
 * The tick's part: submit the `claim`, `bounce` and `fallback` spends due, one by one in
 * {@link fairOrder}, until {@link MAX_TX_SPENDS_PER_RUN} were submitted, none started past
 * `deadline` (epoch ms), each given {@link SPEND_TIMEOUT_MS}. Duplicates in `pending` are merged; `renew` entries are left to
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
  const order = fairOrder(txs, rows, await readAttempts(txs));
  const results: SpendResult[] = [];
  let submitted = 0;
  for (const p of order) {
    if (Date.now() >= deadline || submitted >= MAX_TX_SPENDS_PER_RUN) {
      results.push({ ...p, outcome: "deferred" });
      continue;
    }
    if (rows.has(p.paymentId)) await recordAttempt(p);
    const ms = Math.min(SPEND_TIMEOUT_MS, Math.max(0, deadline - Date.now()));
    const result = await within<SpendResult>(
      attempt(p, rows, ports, AbortSignal.timeout(ms)),
      ms + SPEND_GRACE_MS,
      () => ({ ...p, outcome: "failed", detail: "aborted: no answer in time", unavailable: true })
    );
    results.push(result);
    if (result.outcome === "submitted") submitted++;
    if (result.outcome === "submitted" || result.outcome === "duplicate") await recordSuccess(p);
  }
  await countFailures(results);
  await pruneAttempts();
  // Results in the order spends were attempted, deferred ones in place.
  return { results };
}

/** Why a coin cannot be renewed as the indexer reports it now, or null. */
type Hold = (p: PendingSpend, coin: SpendCoin) => string | null;

/**
 * The renewals in the order they start, from each coin's expiry as the indexer reports it now (or,
 * when it cannot be read, as the watcher stored it):
 *
 * - coins less than {@link RENEW_OVERDUE_MS} from expiry, then the others, each nearest expiry
 *   first; within each of the two a merchant's coins beyond {@link RENEWALS_PER_MERCHANT} come
 *   after everyone else's;
 * - one in four is a coin whose last renewal failed (the overdue ones first, then the least
 *   recently attempted): it keeps a turn without holding the others back;
 * - those that will not go (spent, swept, expired, held) come last and count toward nothing.
 */
async function renewalOrder(
  renewals: PendingSpend[],
  rows: Map<string, PaymentRow>,
  ports: SpendPorts,
  hold: Hold,
  deadline: number
): Promise<PendingSpend[]> {
  const now = Date.now();
  const attempts = await readAttempts(renewals);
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
        const coin = await readCoin(ports, p.coin);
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
  const shared = (list: PendingSpend[]) => {
    const taken = new Map<string, number>();
    const share: PendingSpend[] = [];
    const beyond: PendingSpend[] = [];
    for (const p of list) {
      const merchant = rows.get(p.paymentId)?.merchantPubkey ?? "";
      const count = (taken.get(merchant) ?? 0) + 1;
      taken.set(merchant, count);
      (count <= RENEWALS_PER_MERCHANT ? share : beyond).push(p);
    }
    return [...share, ...beyond];
  };
  const overdue = (p: PendingSpend) => expiry.get(p)! - now < RENEW_OVERDUE_MS;
  const last = (p: PendingSpend) => attempts.get(spendKey(p));
  const failed = (p: PendingSpend) => (last(p)?.failures ?? 0) > 0;
  const fresh = goes.filter((p) => !failed(p));
  const retries = goes
    .filter(failed)
    .sort(
      (a, b) =>
        Number(overdue(b)) - Number(overdue(a)) ||
        last(a)!.lastAttemptAt.getTime() - last(b)!.lastAttemptAt.getTime()
    );
  return [
    ...interleave(
      {
        items: [...shared(fresh.filter(overdue)), ...shared(fresh.filter((p) => !overdue(p)))],
        share: 3,
      },
      { items: retries, share: 1 }
    ),
    ...renewals.filter((p) => Number.isNaN(expiry.get(p)!)),
  ];
}

/**
 * The renew route's part: renew each coin listed for `renew` in {@link renewalOrder}, one intent
 * per coin, at most {@link RENEW_CONCURRENCY} in flight (each waits for a batch), none started past
 * `deadline`. Each is aborted after `timeoutMs` ({@link RENEW_TIMEOUT_MS}), or at the deadline (the
 * SDK deletes an intent aborted before the batch's forfeits, and finishes one already forfeiting),
 * and its slot is freed at most `graceMs` later even if it never answers, so hung renewals cannot
 * stop the job. Results come in the listed order.
 *
 * Intents of one keyless client do not interfere: each has its own signing session, event stream
 * and abort controller (SDK 0.5.20, `renewProgramContractOutputs`). Two coins of the **same
 * payment** are never in flight together, not even when one hangs: renewed in one commitment, the
 * watcher might not tell them apart (`ambiguous_renewal`).
 *
 * A coin the tick is also spending (`claim`, `bounce`, `fallback` listed) is held (`skipped`)
 * unless it is less than {@link RENEW_OVERDUE_MS} from expiry, so the two do not race for it while
 * there is time.
 */
export async function renewPending(
  pending: PendingSpend[],
  options: { deadline: number; ports?: SpendPorts; timeoutMs?: number; graceMs?: number }
): Promise<{ results: SpendResult[] }> {
  const ports = options.ports ?? operatorPorts();
  const { deadline, timeoutMs = RENEW_TIMEOUT_MS, graceMs = RENEW_GRACE_MS } = options;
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
  /** Payments with a renewal not settled yet, given up or not: at most one each. */
  const busy = new Set<string>();
  const slots = new Set<Promise<void>>();
  while (queue.length > 0 && Date.now() < deadline) {
    const next =
      slots.size < RENEW_CONCURRENCY ? queue.findIndex((p) => !busy.has(p.paymentId)) : -1;
    if (next < 0) {
      if (slots.size === 0) break; // only coins of payments whose renewal hangs are left
      await Promise.race(slots);
      continue;
    }
    const [p] = queue.splice(next, 1);
    if (rows.has(p.paymentId)) await recordAttempt(p);
    const left = Math.max(0, deadline - Date.now());
    const ms = Math.min(timeoutMs, left);
    const renewal = attempt(p, rows, ports, AbortSignal.timeout(ms), (coin) => hold(p, coin));
    busy.add(p.paymentId);
    void renewal.then(() => busy.delete(p.paymentId));
    const slot = within<SpendResult>(renewal, ms + graceMs, () => ({
      ...p,
      outcome: "failed",
      detail: "aborted: no answer in time",
      unavailable: true,
    })).then(async (result) => {
      done.set(p.coin, result);
      if (result.outcome === "submitted" || result.outcome === "duplicate") await recordSuccess(p);
      // Failed on its own account: refused by the operator, or given its whole time in vain.
      const timedOut = result.detail?.startsWith("aborted") && ms === timeoutMs;
      // A coin still held by another registration waits among the retries too (its alert is
      // `renew_overdue`, which the sync raises whatever happens here).
      const failed = result.outcome === "failed" && (!result.unavailable || timedOut);
      if (failed || result.outcome === "busy") await recordFailure(p);
      slots.delete(slot);
    });
    slots.add(slot);
  }
  await Promise.all(slots);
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
      claimAt: true,
      arbitrateBy: true,
    },
  });
  return new Map(rows.map((row) => [row.id, row]));
}

/** The payment's stored contract, or null when it has none or it cannot be read. */
async function loadContract(id: string): Promise<StoredContract | null> {
  const row = await db.payment.findUnique({
    where: { id },
    select: {
      contractAddress: true,
      contractParams: true,
      disputeScript: true,
      artifact: true,
      disputedArtifact: true,
    },
  });
  if (!row?.contractAddress || !row.contractParams || !row.disputeScript) return null;
  try {
    return {
      params: JSON.parse(row.contractParams) as PaymentParams,
      openScript: addressToScript(row.contractAddress),
      disputeScript: row.disputeScript,
      artifacts: { artifact: row.artifact, disputedArtifact: row.disputedArtifact },
    };
  } catch (error) {
    console.error("[spends] unreadable contract", id, error);
    return null;
  }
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
  // Until the operator is asked, an error is the indexer's or the database's, not the spend's.
  let asked = false;
  try {
    const row = rows.get(p.paymentId);
    if (!row) return result("refused", { detail: "unknown payment" });
    // Task 2.7's rule, enforced again: the payment's own coin is never bounced.
    if (p.action === "bounce" && p.coin === row.coinOutpoint) {
      return result("refused", { detail: "the payment's own coin" });
    }
    const coin = await readCoin(ports, p.coin, signal);
    if (!coin || isCoinSpent(coin)) return result("duplicate", { detail: "coin spent or gone" });
    if (coin.isSwept) return result("skipped", { detail: "swept" });
    if (coin.expiresAt && coin.expiresAt.getTime() <= Date.now()) {
      return result("skipped", { detail: "expired" });
    }
    const held = hold?.(coin);
    if (held) return result("skipped", { detail: held });
    const contract = await loadContract(p.paymentId);
    if (!contract) return result("refused", { detail: "no stored contract" });
    // The operator would refuse it (the script checks the window): listed without a sync.
    const opens = (coin.expiresAt?.getTime() ?? 0) - contract.params.renewalWindow * 1000;
    if (p.action === "renew" && opens > Date.now()) {
      return result("skipped", { detail: "not in its renewal window yet" });
    }
    const at: ContractName | null =
      coin.script === contract.openScript
        ? "open"
        : coin.script === contract.disputeScript
          ? "disputed"
          : null;
    if (!at) return result("refused", { detail: "coin not at the payment's scripts" });

    const spend = buildSpend(p.action, { params: contract.params, vtxo: coin, at });
    asked = true;
    const outcome = await ports.submit(spend, { artifacts: contract.artifacts, signal });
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
    if (error instanceof CoinBusyError) {
      console.warn("[spends] coin held by a renewal", p.action, p.paymentId, p.coin, error.reason);
      return result("busy", { detail: error.reason });
    }
    if (error instanceof RenewFeeError) {
      console.warn("[spends] renewal charged", p.paymentId, p.coin, error.message);
      await flag(p.paymentId, "renew_fee");
      return result("renew_fee", { detail: error.message });
    }
    const message = error instanceof Error ? error.message : String(error);
    if (signal.aborted) {
      console.warn("[spends] aborted, out of time", p.action, p.paymentId, p.coin);
      return result("failed", {
        detail: `aborted, out of time: ${message}`,
        unavailable: true,
      });
    }
    console.error("[spends] failed", p.action, p.paymentId, p.coin, error);
    return result("failed", {
      detail: message,
      ...(asked && !isRetryableProviderError(error) ? {} : { unavailable: true }),
    });
  }
}
