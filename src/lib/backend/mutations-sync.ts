import "server-only";

import type { Prisma } from "@prisma/client";
import { db } from "@/db";
import { addressToScript } from "@/lib/ark/address";
import { getIndexer, type IndexedCoin } from "@/lib/ark/indexer";
import {
  buyerAmountOf,
  carriesAsset,
  classifySpend,
  renewalOf,
  type ContractLeaves,
  type SpendFunction,
  type WatchedContract,
} from "@/lib/contract/classify";
import type { PaymentParams } from "@/lib/contract/params";
import { CONTRACT_DUST, isCoinSpent, isFundedValue } from "@/lib/contract/spend";
import { parseRefundOffer } from "@/lib/backend/query-payments";
import { addFlag, type PaymentFlag } from "@/lib/payment-flags";
import {
  fullItemRefunds,
  itemsTotal,
  parseItems,
  refundBreakdown,
  type ItemRefund,
} from "@/lib/payment-items";
import { canTransition, type PaymentStatus } from "@/lib/payment-status";
import { EVENT_TYPE_FOR, createPaymentEvent } from "@/lib/webhooks/events";

// The payment watcher (docs/lifecycle.md): reads the coins at a payment's two contract scripts from
// the Arkade indexer and drives the status machine with compare-and-set transitions. Only values
// the indexer reported move a payment; the contract stored at registration (scripts, leaves,
// params) says what they mean. The watcher never derives a contract.

/** One status change this run won. Its webhook event was written with it (`transition`). */
export type Transition = {
  paymentId: string;
  from: PaymentStatus;
  to: PaymentStatus;
  at: Date;
  /** The funding coin's txid (→ paid) or the Arkade transaction that spent the coin. */
  txid?: string;
  /** The contract function that spent the coin. */
  spend?: SpendFunction;
};

/** A spend no key is needed for, due now: the tick submits these (`submitPendingSpends`). */
export type PendingSpend = {
  paymentId: string;
  action: "bounce" | "claim" | "fallback" | "renew";
  /** "txid:vout" of the coin to spend. */
  coin: string;
};

export type SyncResult = {
  transitions: Transition[];
  pending: PendingSpend[];
  /** Payments not synced in this run (their indexer batch failed, or they threw). */
  skipped: string[];
};

/** An unspent funded coin at the open script other than the payment's own (shown to the merchant). */
export type ExtraCoin = { outpoint: string; value: number };

/** Scripts per indexer call (R3: one `getVtxos` answers ≤ 200 scripts in ~130 ms). */
export const SCRIPTS_PER_CALL = 200;
/** Spends followed per payment per run (dispute → arbitration, renewals): a loop guard. */
const MAX_STEPS = 8;
/**
 * A coin listed for renewal with less than this left to its batch expiry is flagged
 * `renew_overdue` (R-P2-31): its renewals have been failing, and it is about to be swept.
 */
export const RENEW_OVERDUE_MS = 12 * 60 * 60 * 1000;
/**
 * The least time a coin must have left to its batch expiry for the payment to become `paid`. The
 * merchant ships on `paid`, and only a renewal keeps the coin alive through the dispute window.
 * The renewal job runs every 15 minutes, up to 15 minutes late, and renews one coin at a time, each
 * waiting for the operator's next batch: 12 h leaves it some 24 to 48 runs, enough to outlast a
 * queue or an operator outage of a few hours. It is also where a coin counts as overdue for
 * renewal, so no payment becomes `paid` on a coin that is already late.
 */
export const MIN_PAID_LIFETIME_MS = RENEW_OVERDUE_MS;

/**
 * Move `paymentId` from `from` to `to` if — and only if — it is still in `from`
 * (`updateMany where { id, status: from }`), writing `patch` with it. True for the one caller that
 * won; false when another run moved it first. `guard` adds conditions to the compare-and-set (e.g.
 * the coin the caller saw: `{ coinOutpoint }`). Throws on a transition the machine forbids.
 *
 * The webhook outbox: in the same database transaction as the winning write, `options.flags` are
 * added to the payment's flag set and the status's webhook event (if it has one) is written with
 * the payment's data as of the change, due at `options.at` (default now). A crash cannot separate
 * the status change from its event, and a lost compare-and-set writes none.
 */
export async function transition(
  paymentId: string,
  from: PaymentStatus,
  to: PaymentStatus,
  patch: Prisma.PaymentUpdateManyMutationInput = {},
  guard: Pick<Prisma.PaymentWhereInput, "coinOutpoint"> = {},
  options: { at?: Date; flags?: readonly PaymentFlag[] } = {}
): Promise<boolean> {
  if (!canTransition(from, to)) throw new Error(`forbidden transition ${from} → ${to}`);
  return db.$transaction(async (tx) => {
    const { count } = await tx.payment.updateMany({
      where: { ...guard, id: paymentId, status: from },
      data: { ...patch, status: to },
    });
    if (count !== 1) return false;
    if (options.flags?.length) {
      // The row is locked by the write above: no concurrent flag write can be lost here.
      const { flags } = await tx.payment.findUniqueOrThrow({
        where: { id: paymentId },
        select: { flags: true },
      });
      const next = options.flags.reduce<string | null>((text, flag) => addFlag(text, flag), flags);
      if (next !== flags) {
        await tx.payment.update({ where: { id: paymentId }, data: { flags: next } });
      }
    }
    const type = EVENT_TYPE_FOR[to];
    if (type) await createPaymentEvent(tx, paymentId, type, options.at ?? new Date());
    return true;
  });
}

/**
 * Add `flags` to the payment's flag set: a compare-and-set on the stored text, retried a few times
 * so concurrent runs adding different flags do not lose one.
 */
export async function addFlags(paymentId: string, flags: Iterable<PaymentFlag>): Promise<void> {
  const wanted = [...flags];
  if (wanted.length === 0) return;
  for (let attempt = 0; attempt < 5; attempt++) {
    const row = await db.payment.findUnique({ where: { id: paymentId }, select: { flags: true } });
    if (!row) return;
    const next = wanted.reduce<string | null>((text, flag) => addFlag(text, flag), row.flags);
    if (next === row.flags) return;
    const { count } = await db.payment.updateMany({
      where: { id: paymentId, flags: row.flags },
      data: { flags: next },
    });
    if (count === 1) return;
  }
}

/**
 * Which items a refund of `received` sats gave back, or null when the payment has no items or the
 * breakdown does not add up: every line for a whole refund (the coin covers their total), the
 * merchant's offer's breakdown for a partial one, kept only when it sums to exactly what the
 * transaction paid the buyer. Read at the transition, before the offer is dropped.
 */
async function refundedItemsOf(
  paymentId: string,
  partial: boolean,
  received: number
): Promise<ItemRefund[] | null> {
  const row = await db.payment.findUnique({
    where: { id: paymentId },
    select: { items: true, merchantRefundOffer: true },
  });
  const items = parseItems(row?.items);
  if (items.length === 0) return null;
  if (!partial) return received >= itemsTotal(items) ? fullItemRefunds(items) : null;
  return refundBreakdown(
    items,
    parseRefundOffer(row?.merchantRefundOffer ?? null)?.items,
    received
  );
}

const WATCH_SELECT = {
  id: true,
  status: true,
  contractAddress: true,
  contractParams: true,
  disputeScript: true,
  contractLeaves: true,
  coinOutpoint: true,
  paidAmount: true,
  extraCoins: true,
  txids: true,
  claimAt: true,
  arbitrateBy: true,
  expiresAt: true,
  vtxoExpiresAt: true,
  flags: true,
} satisfies Prisma.PaymentSelect;

export type WatchRow = Prisma.PaymentGetPayload<{ select: typeof WATCH_SELECT }>;

export const watchSelect = WATCH_SELECT;

/** Statuses whose own coin can still move the payment. */
const OPEN: readonly PaymentStatus[] = ["awaiting_payment", "expired", "paid", "disputed"];
/** Unpaid statuses: the payment's coin, if any, is underpaid or one it cannot count on. */
const UNPAID: readonly PaymentStatus[] = ["awaiting_payment", "expired"];

/**
 * The payments the periodic jobs (tick, renew) sync: `awaiting_payment`, `paid`, `disputed`;
 * `expired` payments with a contract until their `arbitrateBy` (a late payment still moves
 * `expired → paid`) or with a coin (one that did not make it paid, until it settles); and any
 * payment with extra coins, whatever its status.
 */
export function watchedRows(now: Date): Promise<WatchRow[]> {
  return db.payment.findMany({
    where: {
      OR: [
        { status: { in: ["awaiting_payment", "paid", "disputed"] } },
        { status: "expired", contractAddress: { not: null }, arbitrateBy: { gt: now } },
        { extraCoins: { not: null } },
        { status: "expired", coinOutpoint: { not: null } },
      ],
    },
    select: WATCH_SELECT,
    orderBy: { createdAt: "asc" },
  });
}

/** Same logic as the tick, for one payment (`/api/pay/<id>/sync`). */
export async function syncPayment(paymentId: string, now = new Date()): Promise<SyncResult> {
  const row = await db.payment.findUnique({ where: { id: paymentId }, select: WATCH_SELECT });
  if (!row) return { transitions: [], pending: [], skipped: [] };
  return syncRows([row], now);
}

/**
 * `syncPayment` for the public `/api/pay/<id>/sync`: the payment's status afterwards (the only
 * thing that route reveals), or null for an unknown payment.
 */
export async function syncPublicPayment(
  paymentId: string
): Promise<{ result: SyncResult; status: PaymentStatus } | null> {
  const exists = await db.payment.findUnique({ where: { id: paymentId }, select: { id: true } });
  if (!exists) return null;
  const result = await syncPayment(paymentId);
  const { status } = await db.payment.findUniqueOrThrow({
    where: { id: paymentId },
    select: { status: true },
  });
  return { result, status };
}

/**
 * Sync payments against the indexer: the coins at all their scripts in batches of
 * {@link SCRIPTS_PER_CALL}, then each payment on its own. Watched: the open statuses, and any
 * payment with extra coins (whatever its status). A payment whose batch failed, or that throws,
 * is logged, reported in `skipped` and left for the next run; the others go on.
 */
export async function syncRows(rows: WatchRow[], now: Date): Promise<SyncResult> {
  const result: SyncResult = { transitions: [], pending: [], skipped: [] };
  const watched: { row: WatchRow; contract: WatchedContract }[] = [];
  for (const row of rows) {
    if (!OPEN.includes(row.status) && !row.extraCoins) continue;
    try {
      const contract = await watchedContract(row);
      if (contract) watched.push({ row, contract });
    } catch (error) {
      console.error("[sync] cannot watch", row.id, error);
      result.skipped.push(row.id);
    }
  }
  if (watched.length === 0) return result;

  const scripts = [
    ...new Set(watched.flatMap(({ contract }) => [contract.openScript, contract.disputeScript])),
  ];
  const coins = new Map<string, IndexedCoin[]>();
  const failed = new Set<string>();
  const indexer = getIndexer();
  for (let i = 0; i < scripts.length; i += SCRIPTS_PER_CALL) {
    const batch = scripts.slice(i, i + SCRIPTS_PER_CALL);
    try {
      const { vtxos } = await indexer.getVtxos({ scripts: batch });
      for (const coin of vtxos) {
        if (!isValidCoin(coin)) continue;
        coins.set(coin.script, [...(coins.get(coin.script) ?? []), coin]);
      }
    } catch (error) {
      console.error("[sync] indexer getVtxos failed", error);
      for (const script of batch) failed.add(script);
    }
  }

  for (const { row, contract } of watched) {
    if (failed.has(contract.openScript) || failed.has(contract.disputeScript)) {
      result.skipped.push(row.id);
      continue;
    }
    try {
      const one = await advance(row, contract, coins, now);
      result.transitions.push(...one.transitions);
      result.pending.push(...one.pending);
    } catch (error) {
      console.error("[sync] payment", row.id, error);
      result.skipped.push(row.id);
    }
  }
  return result;
}

/** Integer sats and a well-formed outpoint: anything else from the indexer is ignored. */
function isValidCoin(coin: IndexedCoin): boolean {
  return (
    /^[0-9a-f]{64}$/.test(coin.txid) &&
    Number.isSafeInteger(coin.vout) &&
    coin.vout >= 0 &&
    Number.isSafeInteger(coin.value) &&
    coin.value > 0
  );
}

const outpoint = (coin: { txid: string; vout: number }) => `${coin.txid}:${coin.vout}`;
const spent = isCoinSpent;
const appendTxid = (txids: string[], txid: string) =>
  txids.includes(txid) ? txids : [...txids, txid];
const byAge = (a: IndexedCoin, b: IndexedCoin) =>
  a.createdAt.getTime() - b.createdAt.getTime() || outpoint(a).localeCompare(outpoint(b));

/**
 * Why `coin`, whatever its value, cannot make a payment `paid` (empty: it can). The value alone is
 * not money the merchant can count on:
 * - `carries_asset`: the SDK's `.send()` and the operator refuse a spend that does not route the
 *   coin's assets, and none of the app's spends (src/lib/contract/spend.ts) does.
 * - `coin_at_risk`: swept or unrolled (not spendable in Arkade), or without
 *   {@link MIN_PAID_LIFETIME_MS} left. A coin with no expiry time reported is at risk too: the
 *   renewal job could not tell when to renew it.
 */
function unsoundness(coin: IndexedCoin, now: Date): PaymentFlag[] {
  const reasons: PaymentFlag[] = [];
  if (carriesAsset(coin)) reasons.push("carries_asset");
  const left = coin.expiresAt ? coin.expiresAt.getTime() - now.getTime() : 0;
  if (coin.isSwept || coin.isUnrolled || left < MIN_PAID_LIFETIME_MS) reasons.push("coin_at_risk");
  return reasons;
}

/**
 * Whether the tick can submit an Arkade transaction (claim, bounce, fallback) spending `coin`. One
 * that carries an asset, or is swept or past its expiry, would fail on every run and take one of
 * the run's few slots from a spend that works.
 */
function isSubmittable(coin: IndexedCoin, now: Date): boolean {
  return !carriesAsset(coin) && !coin.isSwept && !(coin.expiresAt && coin.expiresAt <= now);
}

/**
 * The contract's own rule (`funded` in payment.ark): short of `amount` by at most the budget. The
 * same function the spend builders check (`bounce` refuses a funded coin, settlement an unfunded).
 */
export const isFunded = isFundedValue;

/**
 * The stored contract of a registered payment, or null. A payment registered without the stored
 * disputed script and leaves is flagged `no_watch_data`, never re-derived here.
 */
async function watchedContract(row: WatchRow): Promise<WatchedContract | null> {
  if (!row.contractAddress || !row.contractParams) return null;
  if (!row.disputeScript || !row.contractLeaves) {
    await addFlags(row.id, ["no_watch_data"]);
    return null;
  }
  return {
    params: JSON.parse(row.contractParams) as PaymentParams,
    openScript: addressToScript(row.contractAddress),
    disputeScript: row.disputeScript,
    leaves: JSON.parse(row.contractLeaves) as ContractLeaves,
  };
}

/** Where a spend of the payment's coin takes it, by the function that spent it. */
const UNPAID_NEXT: Partial<Record<SpendFunction, PaymentStatus>> = {
  release: "released",
  claim: "released",
  refund: "refunded",
  // The merchant and the buyer settled by hand (both signed); not offered by the app on an
  // underpaid coin, but classified rather than left `unclassified`.
  partialRefund: "refunded",
  // The contract lets the buyer dispute any funded coin, short of `amount` or not: from here on it
  // is a dispute like any other (arbiter, `fallback` after T2).
  dispute: "disputed",
  // Not expected (a funded coin cannot be bounced) unless fee-paying renewals shrank it.
  bounce: "refunded",
};
const NEXT: Partial<Record<PaymentStatus, Partial<Record<SpendFunction, PaymentStatus>>>> = {
  // An underpaid coin (funded for the contract, short of `amount`): refunded, disputed, or claimed
  // after T.
  awaiting_payment: UNPAID_NEXT,
  expired: UNPAID_NEXT,
  // `bounce` of a paid coin: only if renewal fees pushed it out of the funded band (R-P2-27).
  paid: {
    release: "released",
    claim: "released",
    refund: "refunded",
    // Merchant and buyer agreed on a split (the buyer's leg is `refundedAmount`).
    partialRefund: "refunded",
    dispute: "disputed",
    bounce: "refunded",
  },
  disputed: {
    arbitrate: "resolved",
    fallback: "resolved",
    refund: "refunded",
    // Merchant and buyer settled the dispute between themselves, without the arbiter.
    partialRefund: "refunded",
  },
};

/** Why the walk along the payment's coin stopped. */
type Stop =
  /** The coin is unspent, or the payment settled: every other coin can be judged. */
  | "settled"
  /** Another run moved the row first: this run's view is stale, it writes nothing more. */
  | "lost"
  /** The walk did not reach the end of the coin's chain (lag, step limit, ambiguity): the coins
   * after it may be the payment's own, so no other coin is judged in this run. */
  | "unfinished";

async function advance(
  row: WatchRow,
  contract: WatchedContract,
  coinsByScript: Map<string, IndexedCoin[]>,
  now: Date
): Promise<Omit<SyncResult, "skipped">> {
  const transitions: Transition[] = [];
  const pending: PendingSpend[] = [];
  const flags = new Set<PaymentFlag>();
  const openCoins = coinsByScript.get(contract.openScript) ?? [];
  const all = [...openCoins, ...(coinsByScript.get(contract.disputeScript) ?? [])];
  const { params } = contract;
  // Due for renewal: inside its window. A due coin with less than RENEW_OVERDUE_MS left was not
  // renewed in time (a successful renewal replaces it with a fresh coin): flag `renew_overdue`.
  const renewDue = (coin: IndexedCoin) => {
    if (!coin.expiresAt) return false;
    const left = coin.expiresAt.getTime() - now.getTime();
    if (left > params.renewalWindow * 1000) return false;
    if (left < RENEW_OVERDUE_MS) flags.add("renew_overdue");
    return true;
  };
  const claimDue = Boolean(row.claimAt && row.claimAt <= now);
  const fallbackDue = Boolean(row.arbitrateBy && row.arbitrateBy <= now);
  // Flags that belong to a write this run won: kept even if a later compare-and-set loses.
  const wonFlags = new Set<PaymentFlag>();
  const lost = async () => {
    await addFlags(row.id, wonFlags);
    return { transitions, pending: [] };
  };

  let status = row.status;
  let coinRef = row.coinOutpoint;
  let txids = row.txids ? (JSON.parse(row.txids) as string[]) : [];
  // What the buyer paid: the value of the payment's coin as sent, whatever renewals took since.
  let paidAmount = row.paidAmount === null ? null : Number(row.paidAmount);

  /**
   * The unpaid payment becomes `paid` by the coin the buyer sent (`arrived`); false when another
   * run moved it first. `late` is written with the transition, so the payment.paid event carries
   * it: the contract takes the money after the pay deadline, but the price may no longer hold.
   */
  const markPaid = async (
    arrived: IndexedCoin,
    seenCoin: string | null,
    patch: Prisma.PaymentUpdateManyMutationInput = {}
  ): Promise<boolean> => {
    const from = status;
    const won = await transition(
      row.id,
      from,
      "paid",
      { ...patch, paidAt: arrived.createdAt },
      { coinOutpoint: seenCoin },
      { at: now, flags: arrived.createdAt > row.expiresAt ? ["late"] : [] }
    );
    if (!won) return false;
    transitions.push({ paymentId: row.id, from, to: "paid", at: now, txid: arrived.txid });
    status = "paid";
    return true;
  };

  const isSound = (coin: IndexedCoin) => unsoundness(coin, now).length === 0;
  /** The coin the buyer sent, when `coin` is the renewal of one (of a renewal, and so on). */
  const originOf = (coin: IndexedCoin): IndexedCoin => {
    let origin = coin;
    for (let step = 0; step < MAX_STEPS; step++) {
      const before = openCoins.find((c) => {
        const renewal = c.settledBy ? renewalOf(contract, c, openCoins) : null;
        return renewal?.kind === "renewed" && outpoint(renewal.coin) === outpoint(origin);
      });
      if (!before) break;
      origin = before;
    }
    return origin;
  };

  // 1. Funding: the first coin the contract counts as funded becomes the payment's coin. `paid`
  // only when it carries the whole `amount` (R-P2-27) and is money the merchant can count on
  // (`unsoundness`). A coin within the renewal budget short of the amount is `underpaid`; either
  // way the payment stays unpaid and the coin is still followed (refund, renewal, claim) until a
  // sound full coin takes its place (step 2). Both writes require that no coin was recorded
  // meanwhile.
  if (UNPAID.includes(status) && !coinRef) {
    const first = openCoins.filter((coin) => isFunded(params, coin.value)).sort(byAge)[0];
    if (first) {
      const reasons = unsoundness(first, now);
      paidAmount = first.value;
      txids = appendTxid(txids, first.txid);
      const patch = {
        paidAmount: BigInt(first.value),
        coinOutpoint: outpoint(first),
        vtxoExpiresAt: first.expiresAt ?? null,
        txids: JSON.stringify(txids),
      };
      if (first.value >= params.amount && reasons.length === 0) {
        if (!(await markPaid(first, null, patch))) return await lost();
      } else {
        const { count } = await db.payment.updateMany({
          where: { id: row.id, status, coinOutpoint: null },
          data: patch,
        });
        if (count === 0) return await lost();
        if (first.value < params.amount) wonFlags.add("underpaid");
        for (const reason of reasons) wonFlags.add(reason);
      }
      coinRef = outpoint(first);
    }
  }

  /**
   * The oldest unspent, sound coin with the whole amount, if there is one, takes the place of the
   * recorded coin, which cannot make the payment paid, and pays it. Anybody can send a coin to the
   * address, so a bad one must not keep the buyer's money from counting.
   */
  const payWithAnother = async (): Promise<"none" | "lost" | "paid"> => {
    const other = openCoins
      .filter((c) => !spent(c) && c.value >= params.amount && isSound(c))
      .sort(byAge)
      .find((c) => outpoint(c) !== coinRef);
    if (!other) return "none";
    const arrived = originOf(other);
    const sent = [arrived.txid];
    const won = await markPaid(arrived, coinRef, {
      coinOutpoint: outpoint(other),
      paidAmount: BigInt(arrived.value),
      vtxoExpiresAt: other.expiresAt ?? null,
      txids: JSON.stringify(sent),
    });
    if (!won) return "lost";
    coinRef = outpoint(other);
    paidAmount = arrived.value;
    txids = sent;
    return "paid";
  };

  // 2. Follow the payment's coin: its spends, renewals and the disputed coin. Every write is a
  // compare-and-set on the status and the coin this run saw; a lost one ends the run for this
  // payment (`lost`), as a stale view must not judge any other coin.
  let stop: Stop = coinRef && OPEN.includes(status) ? "unfinished" : "settled";
  for (let step = 0; step < MAX_STEPS && stop === "unfinished"; step++) {
    const coin = all.find((c) => outpoint(c) === coinRef);
    if (!coin) break; // not indexed yet

    // Still unpaid, and the coin has not moved (unspent, or unrolled out of Arkade). It pays now if
    // it carries the whole amount and is sound: it was at risk when recorded and has been renewed.
    // Otherwise a better coin takes its place. Not while the recorded coin is settled by a renewal
    // that is not resolved: the other coin could be that very renewal.
    const inPlace = !spent(coin) || (coin.isUnrolled && !coin.arkTxId && !coin.settledBy);
    if (UNPAID.includes(status) && inPlace) {
      if (paidAmount !== null && paidAmount >= params.amount && isSound(coin)) {
        const arrived = openCoins.find((c) => c.txid === txids[0]) ?? coin;
        if (!(await markPaid(arrived, coinRef))) return await lost();
      } else {
        const replaced = await payWithAnother();
        if (replaced === "lost") return await lost();
        if (replaced === "paid") continue;
      }
    }

    if (!spent(coin)) {
      if (coin.expiresAt && coin.expiresAt.getTime() !== row.vtxoExpiresAt?.getTime()) {
        const { count } = await db.payment.updateMany({
          where: { id: row.id, status, coinOutpoint: coinRef },
          data: { vtxoExpiresAt: coin.expiresAt },
        });
        if (count === 0) return await lost();
      }
      if (coin.isSwept) flags.add("swept");
      if (carriesAsset(coin)) flags.add("carries_asset");
      // Never `bounce` for the payment's own coin: it was funded when it became the payment's.
      if (isSubmittable(coin, now)) {
        if (status !== "disputed" && claimDue) {
          pending.push({ paymentId: row.id, action: "claim", coin: coinRef! });
        }
        if (status === "disputed" && fallbackDue) {
          pending.push({ paymentId: row.id, action: "fallback", coin: coinRef! });
        }
      }
      if (renewDue(coin)) pending.push({ paymentId: row.id, action: "renew", coin: coinRef! });
      stop = "settled";
      break;
    }

    if (coin.arkTxId) {
      const classified = await classifyArkadeTx(contract, coin);
      if (classified === null) break; // the indexer does not return the transaction (yet)
      const fn = classified.fn;
      const to: PaymentStatus | undefined = fn === "unknown" ? undefined : NEXT[status]?.[fn];
      if (fn === "unknown" || !to) {
        console.warn("[sync] unclassified spend", row.id, coin.arkTxId, fn);
        flags.add("unclassified");
        break;
      }
      // The unpaid payment's coin was refunded or claimed: that settles the payment only if the
      // buyer's money is not waiting in another coin (a merchant could refund its own short coin
      // to close the payment over it). A disputed coin is followed instead.
      if (UNPAID.includes(status) && to !== "disputed") {
        const replaced = await payWithAnother();
        if (replaced === "lost") return await lost();
        if (replaced === "paid") continue;
      }
      txids = appendTxid(txids, coin.arkTxId);
      const patch: Prisma.PaymentUpdateManyMutationInput = { txids: JSON.stringify(txids) };
      const nextRef = to === "disputed" ? `${coin.arkTxId}:0` : coinRef;
      if (to === "disputed") {
        // `dispute` pays the whole coin to output 0, the disputed contract's coin. A release the
        // buyer signed spent the old coin: it can never be co-signed now.
        patch.coinOutpoint = nextRef;
        patch.buyerReleasePsbt = null;
        patch.merchantRefundOffer = null;
      } else {
        patch.settledAt = now;
        // Settled: no offer can apply any more.
        patch.merchantRefundOffer = null;
      }
      if (to === "refunded") {
        // What the buyer received: the whole coin for a refund or bounce, the buyer's leg of a
        // partial refund (read from the transaction the indexer returned).
        const received =
          fn === "partialRefund" ? buyerAmountOf(contract, classified.psbt) : coin.value;
        if (received !== null) {
          patch.refundedAmount = BigInt(received);
          const items = await refundedItemsOf(row.id, fn === "partialRefund", received);
          if (items) patch.refundedItems = JSON.stringify(items);
        }
      }
      if (to === "resolved") {
        patch.verdict = fn;
        // The verdict's split (`arbitrate`: the arbiter's; `fallback`: all back to the buyer, minus
        // the fee): what the buyer's refund script received, read from the transaction.
        const received = buyerAmountOf(contract, classified.psbt);
        if (received !== null) patch.refundedAmount = BigInt(received);
      }
      // `bounced` is written with the transition, so the payment.refunded event carries it.
      const won = await transition(
        row.id,
        status,
        to,
        patch,
        { coinOutpoint: coinRef },
        { at: now, flags: fn === "bounce" ? ["bounced"] : [] }
      );
      if (!won) return await lost();
      transitions.push({
        paymentId: row.id,
        from: status,
        to,
        at: now,
        txid: coin.arkTxId,
        spend: fn,
      });
      status = to;
      coinRef = nextRef;
      if (!OPEN.includes(status)) stop = "settled";
      continue;
    }

    if (coin.settledBy) {
      const renewal = renewalOf(contract, coin, all);
      if (renewal.kind === "ambiguous") {
        // Several coins of the commitment could be this one's: none is judged (no bounce, no
        // extra coin) until it is resolved by hand.
        console.warn("[sync] ambiguous renewal", row.id, coinRef);
        flags.add("ambiguous_renewal");
        break;
      }
      if (renewal.kind === "none") break; // the renewed coin is not indexed yet
      const next = renewal.coin;
      const { count } = await db.payment.updateMany({
        where: { id: row.id, status, coinOutpoint: coinRef },
        data: {
          coinOutpoint: outpoint(next),
          vtxoExpiresAt: next.expiresAt ?? null,
          lastRenewedAt: now,
          // The buyer's release and the merchant's refund offer spend the old coin: the signer
          // must sign the renewed one again.
          buyerReleasePsbt: null,
          merchantRefundOffer: null,
        },
      });
      if (count === 0) return await lost();
      coinRef = outpoint(next);
      continue;
    }

    break; // spent otherwise (e.g. unrolled): nothing the watcher can classify
  }

  // 3. Every other unspent coin at the open script, judged only when the walk reached the end of
  // the payment's chain (a coin after an unfinished walk may be the payment's own renewal).
  // Funded ones ("extra coins": a second payment, or a full coin after an underpaid one) are
  // watched like the payment's coin (renew, claim) and shown to the merchant, who may refund them
  // before T; their spends never move the status. Unfunded ones are refunded by `bounce`.
  if (stop === "settled") {
    const extras: ExtraCoin[] = [];
    const others: PendingSpend[] = [];
    for (const coin of [...openCoins].sort(byAge)) {
      const ref = outpoint(coin);
      if (spent(coin) || ref === coinRef) continue;
      const submittable = isSubmittable(coin, now);
      if (!isFunded(params, coin.value)) {
        if (submittable) others.push({ paymentId: row.id, action: "bounce", coin: ref });
        // Not `carries_asset`: anybody can send dust here, and it says nothing about the payment.
        else if (carriesAsset(coin)) flags.add("unspendable");
        continue;
      }
      extras.push({ outpoint: ref, value: coin.value });
      if (coin.isSwept) flags.add("swept");
      if (carriesAsset(coin)) flags.add("carries_asset");
      if (claimDue && submittable) others.push({ paymentId: row.id, action: "claim", coin: ref });
      if (renewDue(coin)) others.push({ paymentId: row.id, action: "renew", coin: ref });
    }
    const extraCoins = extras.length > 0 ? JSON.stringify(extras) : null;
    if (extraCoins !== row.extraCoins) {
      const { count } = await db.payment.updateMany({
        where: { id: row.id, status, coinOutpoint: coinRef, extraCoins: row.extraCoins },
        data: { extraCoins },
      });
      if (count === 0) return await lost();
    }
    pending.push(...others);
    if (extras.length > 0) flags.add("extra_coin");
  } else {
    // An unfinished walk (an ambiguous renewal, an unclassified or unrolled spend, lag, the step
    // limit) may stop at the same place every run: the money must still not be left to expire.
    // Every unspent coin of the payment's scripts is renewed in its window; claimed after T when it
    // is funded at the open script and the payment is not disputed; and, at the disputed script,
    // sent through `fallback` after T2, once the arbiter's time is over, if it can be (a dust coin
    // sent there by anybody cannot). No bounce and no `extraCoins` write: which coin is the
    // payment's own is not known (R-P2-29).
    for (const coin of all.filter((c) => !spent(c)).sort(byAge)) {
      const ref = outpoint(coin);
      if (renewDue(coin)) pending.push({ paymentId: row.id, action: "renew", coin: ref });
      if (carriesAsset(coin) && isFunded(params, coin.value)) flags.add("carries_asset");
      if (!isSubmittable(coin, now)) continue;
      if (
        claimDue &&
        status !== "disputed" &&
        coin.script === contract.openScript &&
        isFunded(params, coin.value)
      ) {
        pending.push({ paymentId: row.id, action: "claim", coin: ref });
      }
      if (
        fallbackDue &&
        coin.script === contract.disputeScript &&
        coin.value - params.fee >= CONTRACT_DUST
      ) {
        pending.push({ paymentId: row.id, action: "fallback", coin: ref });
      }
    }
  }

  for (const flag of wonFlags) flags.add(flag);
  await addFlags(row.id, flags);
  return { transitions, pending };
}

/**
 * The function that spent `coin` (with the transaction that did), "unknown", or null when the
 * indexer returned no transaction.
 */
async function classifyArkadeTx(
  contract: WatchedContract,
  coin: IndexedCoin
): Promise<{ fn: SpendFunction | "unknown"; psbt: string } | null> {
  const { txs } = await getIndexer().getVirtualTxs([coin.arkTxId!]);
  if (txs.length === 0) return null;
  for (const psbt of txs) {
    const fn = classifySpend(contract, coin, { kind: "arkade-tx", psbt });
    if (fn !== "unknown") return { fn, psbt };
  }
  return { fn: "unknown", psbt: txs[0] };
}
