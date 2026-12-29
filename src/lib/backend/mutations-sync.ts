import "server-only";

import type { Prisma } from "@prisma/client";
import { db, lenientDb } from "@/db";
import { addressToScript } from "@/lib/ark/address";
import { getIndexer, type IndexedCoin } from "@/lib/ark/indexer";
import { readCoins, readOutpoints, type CoinView } from "@/lib/backend/read-coins";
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
import { CONTRACT_DUST, isCoinSpent, isFundedValue, isStranded } from "@/lib/contract/spend";
import { parseRefundOffer, storedPrice } from "@/lib/backend/query-payments";
import {
  claimPublicSync,
  publicSyncWait,
  setCoinDue,
  setDisputedExtras,
  stampSynced,
} from "@/lib/backend/watch-list";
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
import { abortable } from "@/lib/within";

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
  /** Payments not synced in this run (their coins could not be read, or not all, or they threw). */
  skipped: string[];
};

/** What a sync learned about reading its payments' coins, for `recordReads`. */
export type ReadReport = {
  /** Read whole. */
  whole: string[];
  /** Not read, only by their unspent and known coins, or their walk failed. Not those not reached. */
  troubled: string[];
  /** The indexer told something about at least one payment: a failed read is that payment's own. */
  answered: boolean;
};

/** An unspent funded coin at the open script other than the payment's own (shown to the merchant). */
export type ExtraCoin = { outpoint: string; value: number };

/** How long reading one coin by its outpoint may take. */
export const INDEXER_TIMEOUT_MS = 8_000;
/** How long one payment's walk may take: a transaction read per spend it follows. */
export const PAYMENT_TIMEOUT_MS = 8_000;
/** How long a public sync may take in all. */
const PUBLIC_SYNC_TIMEOUT_MS = 10_000;
/** How long one sync of some payments (a chunk, at most ~100) may take. */
export const SYNC_TIMEOUT_MS = 20_000;
/** The part of a sync's time its reads may take: the rest is for the payments read by then. */
const READ_SHARE = 0.7;
/** Coins to bounce listed at most for a payment whose address cannot be read whole. */
const MAX_BOUNCES_LISTED = 20;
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
 * transaction paid the buyer. On a priced payment the entries are cents, set against `amount` (the
 * contract's sats) at the payment's rate. Read at the transition, before the offer is dropped.
 */
async function refundedItemsOf(
  paymentId: string,
  partial: boolean,
  received: number,
  amount: number
): Promise<ItemRefund[] | null> {
  // Display data: items that do not open must not stop the refund from being recorded.
  const row = await lenientDb.payment.findUnique({
    where: { id: paymentId },
    select: { items: true, merchantRefundOffer: true, currency: true, priceValue: true },
  });
  const price = row ? storedPrice(row) : null;
  const items = parseItems(row?.items);
  if (items.length === 0) return null;
  if (!partial) {
    // The whole coin covers the lines: their total in sats, or the sats the price was fixed at.
    return received >= (price ? amount : itemsTotal(items))
      ? fullItemRefunds(items, price !== null)
      : null;
  }
  return refundBreakdown(
    items,
    parseRefundOffer(row?.merchantRefundOffer ?? null)?.items,
    received,
    price ? { price, amount } : undefined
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
  disputedExtras: true,
  txids: true,
  claimAt: true,
  arbitrateBy: true,
  expiresAt: true,
  vtxoExpiresAt: true,
  coinDueAt: true,
  flags: true,
} satisfies Prisma.PaymentSelect;

export type WatchRow = Prisma.PaymentGetPayload<{ select: typeof WATCH_SELECT }>;

/** Statuses whose own coin can still move the payment. */
const OPEN: readonly PaymentStatus[] = ["awaiting_payment", "expired", "paid", "disputed"];
/** Unpaid statuses: the payment's coin, if any, is underpaid or one it cannot count on. */
const UNPAID: readonly PaymentStatus[] = ["awaiting_payment", "expired"];

/** The payments as a sync needs them (which ones a run takes: `watchPage`, `renewalPage`). */
export function loadRows(ids: string[]): Promise<WatchRow[]> {
  return db.payment.findMany({ where: { id: { in: ids } }, select: WATCH_SELECT });
}

/**
 * What the jobs can still do for payments they could not read: the spends of every coin the database
 * knows of, `renew` and, once their time has come, `claim` or `fallback`. That needs no sync: the
 * spend jobs read each coin again by its outpoint and leave one that is spent, at the wrong script
 * or (`renew`) whose window is not open. The renewal job needs the settlements too: they tell it to
 * leave the coin to the tick while there is time.
 */
export async function storedSpends(ids: string[], now: Date): Promise<PendingSpend[]> {
  if (ids.length === 0) return [];
  const rows = await db.payment.findMany({
    where: { id: { in: ids } },
    select: {
      id: true,
      status: true,
      coinOutpoint: true,
      extraCoins: true,
      disputedExtras: true,
      claimAt: true,
      arbitrateBy: true,
    },
  });
  return rows.flatMap((row) => {
    const spendsOf = (coin: string, disputed: boolean): PendingSpend[] => {
      const settleAt = disputed ? row.arbitrateBy : row.claimAt;
      const pending: PendingSpend[] = [{ paymentId: row.id, action: "renew", coin }];
      if (settleAt && settleAt <= now) {
        pending.push({ paymentId: row.id, action: disputed ? "fallback" : "claim", coin });
      }
      return pending;
    };
    return [
      ...(row.coinOutpoint && OPEN.includes(row.status)
        ? spendsOf(row.coinOutpoint, row.status === "disputed")
        : []),
      // Extra coins are at the open script whatever became of the payment.
      ...extrasOf(row.extraCoins).flatMap((extra) => spendsOf(extra.outpoint, false)),
      ...disputedExtrasOf(row.disputedExtras).flatMap((coin) => spendsOf(coin, true)),
    ];
  });
}

/** The spends a sync listed, with those of `unread` payments it could not list (`storedSpends`). */
export async function withStoredSpends(
  listed: PendingSpend[],
  unread: string[],
  now: Date,
  wanted: (p: PendingSpend) => boolean = () => true
): Promise<PendingSpend[]> {
  const key = (p: PendingSpend) => `${p.action}|${p.coin}`;
  const seen = new Set(listed.map(key));
  return [
    ...listed,
    ...(await storedSpends(unread, now)).filter((p) => wanted(p) && !seen.has(key(p))),
  ];
}

const extrasOf = (text: string | null) => (text ? (JSON.parse(text) as ExtraCoin[]) : []);
const disputedExtrasOf = (text: string | null) => (text ? (JSON.parse(text) as string[]) : []);
/** Whether a sync still has coins to follow: a settled payment only while an extra one is left. */
const isWatched = (row: Pick<WatchRow, "status" | "extraCoins" | "disputedExtras">) =>
  OPEN.includes(row.status) || row.extraCoins !== null || row.disputedExtras !== null;

/** Same logic as the tick, for one payment, whenever it was last read. */
export async function syncPayment(
  paymentId: string,
  now = new Date(),
  timeoutMs = SYNC_TIMEOUT_MS
): Promise<SyncResult & ReadReport> {
  return syncRows(await loadRows([paymentId]), now, timeoutMs);
}

export type PublicSync = {
  status: PaymentStatus;
  /** Whether the coins were read for this answer. */
  read: boolean;
  /** Not read, though the payment can still move: ask again after this long. */
  retryAfterMs?: number;
};

/**
 * The sync behind the public `/api/pay/<id>/sync`: the payment's status afterwards, or null for an
 * unknown payment. The indexer is read only for a payment that can still move, at most once per
 * `PUBLIC_SYNC_INTERVAL_MS` whoever asks, and less often after a read that failed
 * (`claimPublicSync`); otherwise the answer is the stored status, with the time to ask again.
 */
export async function syncPublicPayment(
  paymentId: string,
  now = new Date()
): Promise<PublicSync | null> {
  const read = () =>
    db.payment.findUnique({
      where: { id: paymentId },
      select: { status: true, contractAddress: true, extraCoins: true, disputedExtras: true },
    });
  const payment = await read();
  if (!payment) return null;
  const canMove = payment.contractAddress && isWatched(payment);
  if (!canMove) return { status: payment.status, read: false };
  if (await claimPublicSync(paymentId, now)) {
    const { skipped } = await syncPayment(paymentId, now, PUBLIC_SYNC_TIMEOUT_MS);
    const { status } = (await read()) ?? payment;
    if (skipped.length === 0) return { status, read: true };
    return { status, read: false, retryAfterMs: await publicSyncWait(paymentId, now) };
  }
  // The read that holds the interval may have changed the status since.
  const { status } = (await read()) ?? payment;
  const retryAfterMs = await publicSyncWait(paymentId, now, PUBLIC_SYNC_TIMEOUT_MS);
  return { status, read: false, retryAfterMs };
}

/**
 * Sync payments against the indexer: their coins (`readCoins`), then each payment on its own.
 * Watched: the open statuses, and any payment with extra coins, disputed or not (`isWatched`). A payment
 * whose coins could not be read, whose walk took more than {@link PAYMENT_TIMEOUT_MS}, or that
 * throws, is logged, reported in `skipped` and left for the next run; the others go on. After
 * `timeoutMs` the rest is skipped: the reads get only {@link READ_SHARE} of it, so that the payments
 * read in time are always synced.
 *
 * The payments whose coins were read are stamped (`last_synced_at` = `now`, which must not be later
 * than the call). One of which only a part is known is synced as far as that goes, and not stamped.
 */
export async function syncRows(
  rows: WatchRow[],
  now: Date,
  timeoutMs = SYNC_TIMEOUT_MS
): Promise<SyncResult & ReadReport> {
  const signal = AbortSignal.timeout(Math.max(0, timeoutMs));
  const result: SyncResult & ReadReport = {
    transitions: [],
    pending: [],
    skipped: [],
    whole: [],
    troubled: [],
    answered: false,
  };
  const synced: string[] = [];
  const watched: { row: WatchRow; contract: WatchedContract }[] = [];
  for (const row of rows) {
    if (!isWatched(row)) continue;
    try {
      const contract = await watchedContract(row);
      if (contract) watched.push({ row, contract });
      else synced.push(row.id); // nothing to read
    } catch (error) {
      console.error("[sync] cannot watch", row.id, error);
      result.skipped.push(row.id);
      result.troubled.push(row.id);
    }
  }

  const { views, failed } = await readCoins(
    watched.map(({ row, contract }) => ({
      id: row.id,
      scripts: [contract.openScript, contract.disputeScript],
      known: [
        ...(row.coinOutpoint ? [row.coinOutpoint] : []),
        ...extrasOf(row.extraCoins).map((extra) => extra.outpoint),
        ...disputedExtrasOf(row.disputedExtras),
      ],
    })),
    timeoutMs * READ_SHARE
  );
  result.answered = views.size > 0;
  result.troubled.push(...failed);
  for (const { row, contract } of watched) {
    const view = views.get(row.id);
    if (!view || signal.aborted) {
      result.skipped.push(row.id);
      continue;
    }
    try {
      const walk = AbortSignal.any([signal, AbortSignal.timeout(PAYMENT_TIMEOUT_MS)]);
      const one = await advance(row, contract, view, now, walk);
      result.transitions.push(...one.transitions);
      result.pending.push(...one.pending);
      (view.whole ? result.whole : result.troubled).push(row.id);
      (view.partial ? result.skipped : synced).push(row.id);
    } catch (error) {
      console.error("[sync] payment", row.id, error);
      result.skipped.push(row.id);
      result.troubled.push(row.id);
    }
  }
  await stampSynced(synced, now).catch((error) =>
    console.error("[sync] cannot record the sync", error)
  );
  return result;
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
 * - `unrolled`: put on-chain with the money still in it (`isStranded`), where no renewal reaches it.
 * - `coin_at_risk`: swept (not spendable in Arkade), or without {@link MIN_PAID_LIFETIME_MS} left. A
 *   coin with no expiry time reported is at risk too: the renewal job could not tell when to renew it.
 */
function unsoundness(coin: IndexedCoin, now: Date): PaymentFlag[] {
  const reasons: PaymentFlag[] = [];
  if (carriesAsset(coin)) reasons.push("carries_asset");
  const left = coin.expiresAt ? coin.expiresAt.getTime() - now.getTime() : 0;
  if (isStranded(coin)) reasons.push("unrolled");
  else if (coin.isSwept || left < MIN_PAID_LIFETIME_MS) reasons.push("coin_at_risk");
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
  view: CoinView,
  now: Date,
  signal: AbortSignal
): Promise<Omit<SyncResult, "skipped">> {
  const transitions: Transition[] = [];
  const pending: PendingSpend[] = [];
  const flags = new Set<PaymentFlag>();
  const openCoins = view.coins.filter((coin) => coin.script === contract.openScript);
  const all = [
    ...openCoins,
    ...view.coins.filter((coin) => coin.script === contract.disputeScript),
  ];
  /** The coin the walk is at. One already spent is missing from a view without the history. */
  const coinAt = async (ref: string | null): Promise<IndexedCoin | undefined> => {
    const seen = all.find((c) => outpoint(c) === ref);
    if (seen || !ref || view.whole) return seen;
    const { coins } = await readOutpoints([ref], signal);
    const coin = coins.find((c) => outpoint(c) === ref);
    if (coin?.script === contract.openScript) openCoins.push(coin);
    if (coin) all.push(coin);
    return coin;
  };
  const { params } = contract;
  // Due for renewal: inside its window. A due coin with less than RENEW_OVERDUE_MS left was not
  // renewed in time (a successful renewal replaces it with a fresh coin): flag `renew_overdue`.
  // When the first window of the coins judged opens is recorded (`coinDueAt`): the renewal job
  // finds the payment by it. A coin swept or past its expiry cannot be renewed any more.
  let coinDueAt: Date | null = null;
  const renewDue = (coin: IndexedCoin) => {
    if (!coin.expiresAt) return false;
    const left = coin.expiresAt.getTime() - now.getTime();
    const opens = new Date(coin.expiresAt.getTime() - params.renewalWindow * 1000);
    if (left > 0 && !coin.isSwept && (!coinDueAt || opens < coinDueAt)) coinDueAt = opens;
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

  let disputedExtras = row.disputedExtras;
  /** The live funded coins at the disputed script other than the payment's own. */
  const otherDisputed = () =>
    all
      .filter((c) => c.script === contract.disputeScript && !spent(c) && !c.isSwept)
      .filter((c) => outpoint(c) !== coinRef && isFunded(params, c.value))
      .sort(byAge);
  /**
   * Those to remember (`disputed_extras`), plus the recorded ones not proven gone: spent by an Arkade
   * transaction, put on-chain, swept, or renewed into a coin that is here. Nothing else keeps a
   * settled payment on the watch list, so a coin the indexer does not show (yet) is not dropped.
   * Never the payment's own coin, which another run may have recorded before it knew it was that.
   */
  const disputedToKeep = (alsoKnown: string[] = []): string | null => {
    const isGone = (ref: string) => {
      const c = all.find((other) => outpoint(other) === ref);
      if (!c || view.partial) return false;
      if (!spent(c)) return Boolean(c.isSwept);
      if (c.arkTxId || isStranded(c)) return true;
      return Boolean(c.settledBy) && renewalOf(contract, c, all).kind === "renewed";
    };
    const refs = new Set([
      ...otherDisputed().map(outpoint),
      ...[...disputedExtrasOf(row.disputedExtras), ...alsoKnown].filter(
        (ref) => ref !== coinRef && !isGone(ref)
      ),
    ]);
    return refs.size > 0 ? JSON.stringify([...refs]) : null;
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
    const coin = await coinAt(coinRef);
    if (!coin) break; // not indexed yet

    // Still unpaid, and the coin has not moved (unspent, or unrolled out of Arkade). It pays now if
    // it carries the whole amount and is sound: it was at risk when recorded and has been renewed.
    // Otherwise a better coin takes its place. Not while the recorded coin is settled by a renewal
    // that is not resolved: the other coin could be that very renewal.
    const inPlace = !spent(coin) || isStranded(coin);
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
      const classified = await classifyArkadeTx(contract, coin, signal);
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
        // With the status that takes the payment off the watch list, what must keep it there. Only
        // ever added here: this write does not compare what another run may have recorded. After a
        // partial read nothing seen proves nothing: an empty list has the coins read again.
        const left = disputedToKeep() ?? (view.partial ? "[]" : null);
        if (left) patch.disputedExtras = disputedExtras = left;
      }
      if (to === "refunded") {
        // What the buyer received: the whole coin for a refund or bounce, the buyer's leg of a
        // partial refund (read from the transaction the indexer returned).
        const received =
          fn === "partialRefund" ? buyerAmountOf(contract, classified.psbt) : coin.value;
        if (received !== null) {
          patch.refundedAmount = BigInt(received);
          const items = await refundedItemsOf(
            row.id,
            fn === "partialRefund",
            received,
            params.amount
          );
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

    // Put on-chain: only the merchant and the buyer together can move it now. No spend is listed.
    if (isStranded(coin)) flags.add("unrolled");
    break; // spent otherwise: nothing the watcher can classify
  }
  // The same for any other coin of the buyer's (dust says nothing about the payment).
  if (all.some((c) => isStranded(c) && isFunded(params, c.value))) flags.add("unrolled");

  // 3. Every other unspent coin at the open script, judged only when the walk reached the end of
  // the payment's chain (a coin after an unfinished walk may be the payment's own renewal).
  // Funded ones ("extra coins": a second payment, or a full coin after an underpaid one) are
  // watched like the payment's coin (renew, claim) and shown to the merchant, who may refund them
  // before T; their spends never move the status. Unfunded ones are refunded by `bounce`.
  let extraCoins = row.extraCoins;
  if (stop === "settled") {
    const extras: ExtraCoin[] = [];
    const others: PendingSpend[] = [];
    let bounces = 0;
    for (const coin of [...openCoins].sort(byAge)) {
      const ref = outpoint(coin);
      if (spent(coin) || ref === coinRef) continue;
      const submittable = isSubmittable(coin, now);
      if (!isFunded(params, coin.value)) {
        if (submittable && (view.whole || bounces++ < MAX_BOUNCES_LISTED)) {
          others.push({ paymentId: row.id, action: "bounce", coin: ref });
        }
        // Not `carries_asset`: anybody can send dust here, and it says nothing about the payment.
        else if (carriesAsset(coin)) flags.add("unspendable");
        continue;
      }
      extras.push({ outpoint: ref, value: coin.value });
      if (carriesAsset(coin)) flags.add("carries_asset");
      if (claimDue && submittable) others.push({ paymentId: row.id, action: "claim", coin: ref });
      if (renewDue(coin)) others.push({ paymentId: row.id, action: "renew", coin: ref });
    }
    // 4. The other coins at the disputed script: the buyer paid more than once and reported a problem
    // with another payment too. Renewed, and refunded by `fallback` after T2, like the payment's own
    // disputed coin, until they are gone; their spends never move the status either. Not in
    // `extraCoins`, which the API says are at the open script. Unfunded ones are a stranger's: ignored.
    for (const coin of otherDisputed()) {
      const ref = outpoint(coin);
      if (carriesAsset(coin)) flags.add("carries_asset");
      if (fallbackDue && isSubmittable(coin, now)) {
        others.push({ paymentId: row.id, action: "fallback", coin: ref });
      }
      if (renewDue(coin)) others.push({ paymentId: row.id, action: "renew", coin: ref });
    }
    if (all.some((c) => c.isSwept && !spent(c) && isFunded(params, c.value))) flags.add("swept");
    const moved = await movedExtras(row, contract, all, signal);
    // Written before `extraCoins`: a coin that moved from one to the other is never in neither. The
    // empty list (coins to be read again) goes only once they were read.
    const keep = disputedToKeep(moved.disputed) ?? (view.partial ? disputedExtras : null);
    if (keep !== disputedExtras) {
      const seen = { status, coinOutpoint: coinRef, extraCoins, disputedExtras };
      if (!(await setDisputedExtras(row.id, seen, keep))) return await lost();
      disputedExtras = keep;
    }

    // Known extra coins a partial view does not show are not gone, nor is one whose spend cannot be
    // read yet: it may have been disputed or renewed, and then its new coin is still to be recorded.
    const listed = [...extras, ...moved.unread];
    if (!view.partial) extraCoins = listed.length > 0 ? JSON.stringify(listed) : null;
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

  // No coin of its own, only some to bounce: the tick must come back until they are gone, however
  // long the payment has been expired.
  if (!coinRef && !extraCoins && !disputedExtras && pending.some((p) => p.action === "bounce")) {
    coinDueAt = row.coinDueAt ?? now;
  }
  let due = coinDueAt as Date | null; // assigned in a closure, which the compiler cannot see
  // The coin the recorded time is about may be one a partial view does not show.
  if (view.partial && row.coinDueAt && (!due || row.coinDueAt < due)) due = row.coinDueAt;
  if (due?.getTime() !== row.coinDueAt?.getTime()) {
    const seen = { status, coinOutpoint: coinRef, extraCoins, disputedExtras };
    if (!(await setCoinDue(row.id, seen, due))) return await lost();
  }

  for (const flag of wonFlags) flags.add(flag);
  await addFlags(row.id, flags);
  return { transitions, pending };
}

/**
 * The recorded extra coins spent by a transaction whose outputs the indexer does not show at the
 * payment's scripts: `disputed`, the coins of those the buyer has just disputed, which nothing else
 * tells of; `unread`, those whose transaction it does not return (yet), which may be the same, and
 * those spent with neither a transaction nor a renewal of their own to show (yet).
 */
async function movedExtras(
  row: WatchRow,
  contract: WatchedContract,
  coins: IndexedCoin[],
  signal: AbortSignal
): Promise<{ disputed: string[]; unread: ExtraCoin[] }> {
  const recorded = new Set(extrasOf(row.extraCoins).map((extra) => extra.outpoint));
  const moved = coins.filter(
    (c) => c.arkTxId && recorded.has(outpoint(c)) && !coins.some((n) => n.txid === c.arkTxId)
  );
  const unknown = coins.filter(
    (c) =>
      recorded.has(outpoint(c)) &&
      isCoinSpent(c) &&
      !c.arkTxId &&
      !isStranded(c) &&
      renewalOf(contract, c, coins).kind !== "renewed"
  );
  const spends = await Promise.all(
    moved.map((c) =>
      classifyArkadeTx(contract, c, signal).catch((error) => {
        if (signal.aborted) throw error;
        console.error(`[sync] cannot read the spend of an extra coin of ${row.id}`, error);
        return null;
      })
    )
  );
  return {
    disputed: moved.flatMap((c, i) => (spends[i]?.fn === "dispute" ? [`${c.arkTxId}:0`] : [])),
    unread: [...moved.filter((_, i) => spends[i] === null), ...unknown].map((c) => ({
      outpoint: outpoint(c),
      value: c.value,
    })),
  };
}

/**
 * The function that spent `coin` (with the transaction that did), "unknown", or null when the
 * indexer returned no transaction.
 */
async function classifyArkadeTx(
  contract: WatchedContract,
  coin: IndexedCoin,
  signal: AbortSignal
): Promise<{ fn: SpendFunction | "unknown"; psbt: string } | null> {
  const { txs } = await abortable(getIndexer().getVirtualTxs([coin.arkTxId!]), signal);
  if (txs.length === 0) return null;
  for (const psbt of txs) {
    const fn = classifySpend(contract, coin, { kind: "arkade-tx", psbt });
    if (fn !== "unknown") return { fn, psbt };
  }
  return { fn: "unknown", psbt: txs[0] };
}
