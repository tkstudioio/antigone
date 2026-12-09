import "server-only";

import type { Prisma } from "@prisma/client";
import { db } from "@/db";
import { addressToScript } from "@/lib/ark/address";
import { getIndexer, type IndexedCoin } from "@/lib/ark/indexer";
import { getOperatorInfo } from "@/lib/ark/operator";
import {
  classifySpend,
  renewedCoin,
  type ContractLeaves,
  type SpendFunction,
  type WatchedContract,
} from "@/lib/contract/classify";
import { deriveContract } from "@/lib/contract/derive";
import { RENEWALS } from "@/lib/contract/fee";
import type { PaymentParams } from "@/lib/contract/params";
import { canTransition, type PaymentStatus } from "@/lib/payment-status";

// The payment watcher (docs/lifecycle.md): reads the coins at a payment's two contract scripts from
// the Arkade indexer and drives the status machine with compare-and-set transitions. Only values
// the indexer reported move a payment; the stored contract (scripts, leaves, params) says what
// they mean.

/** One status change this run won. Side effects (webhooks, Task 2.8) hang off these only. */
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

/** A spend no key is needed for, due now: Task 2.9 submits these. */
export type PendingSpend = {
  paymentId: string;
  action: "bounce" | "claim" | "fallback" | "renew";
  /** "txid:vout" of the coin to spend. */
  coin: string;
};

export type SyncResult = { transitions: Transition[]; pending: PendingSpend[] };

/** Scripts per indexer call (R3: one `getVtxos` answers ≤ 200 scripts in ~130 ms). */
export const SCRIPTS_PER_CALL = 200;
/** Spends followed per payment per run (dispute → arbitration, renewals): a loop guard. */
const MAX_STEPS = 8;

/**
 * Move `paymentId` from `from` to `to` if — and only if — it is still in `from`
 * (`updateMany where { id, status: from }`), writing `patch` with it. True for the one caller that
 * won; false when another run moved it first. Throws on a transition the machine forbids.
 */
export async function transition(
  paymentId: string,
  from: PaymentStatus,
  to: PaymentStatus,
  patch: Prisma.PaymentUpdateManyMutationInput = {}
): Promise<boolean> {
  if (!canTransition(from, to)) throw new Error(`forbidden transition ${from} → ${to}`);
  const { count } = await db.payment.updateMany({
    where: { id: paymentId, status: from },
    data: { ...patch, status: to },
  });
  return count === 1;
}

const WATCH_SELECT = {
  id: true,
  status: true,
  contractAddress: true,
  contractParams: true,
  disputeScript: true,
  contractLeaves: true,
  coinOutpoint: true,
  txids: true,
  claimAt: true,
  arbitrateBy: true,
  vtxoExpiresAt: true,
  flag: true,
} satisfies Prisma.PaymentSelect;

export type WatchRow = Prisma.PaymentGetPayload<{ select: typeof WATCH_SELECT }>;

export const watchSelect = WATCH_SELECT;

/** Statuses whose coins can still move the payment. */
const WATCHED: readonly PaymentStatus[] = ["awaiting_payment", "expired", "paid", "disputed"];

/** Same logic as the tick, for one payment (`/api/pay/<id>/sync`). */
export async function syncPayment(paymentId: string, now = new Date()): Promise<SyncResult> {
  const row = await db.payment.findUnique({ where: { id: paymentId }, select: WATCH_SELECT });
  if (!row) return { transitions: [], pending: [] };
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
 * {@link SCRIPTS_PER_CALL}, then each payment on its own. A payment that fails is logged and
 * left for the next run; the others go on.
 */
export async function syncRows(rows: WatchRow[], now: Date): Promise<SyncResult> {
  const result: SyncResult = { transitions: [], pending: [] };
  const watched: { row: WatchRow; contract: WatchedContract }[] = [];
  for (const row of rows) {
    if (!WATCHED.includes(row.status)) continue;
    try {
      const contract = await watchedContract(row);
      if (contract) watched.push({ row, contract });
    } catch (error) {
      console.error("[sync] cannot watch", row.id, error);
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
    if (failed.has(contract.openScript) || failed.has(contract.disputeScript)) continue;
    try {
      const one = await advance(row, contract, coins, now);
      result.transitions.push(...one.transitions);
      result.pending.push(...one.pending);
    } catch (error) {
      console.error("[sync] payment", row.id, error);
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
const spent = (coin: IndexedCoin) =>
  Boolean(coin.isSpent || coin.spentBy || coin.arkTxId || coin.settledBy);
const appendTxid = (txids: string[], txid: string) =>
  txids.includes(txid) ? txids : [...txids, txid];

/** The contract's own rule (`funded` in payment.ark): short of `amount` by at most the budget. */
export function isFunded(params: PaymentParams, value: number): boolean {
  return BigInt(params.amount) - BigInt(value) <= BigInt(RENEWALS) * BigInt(params.maxRenewFee);
}

/**
 * The stored contract of a registered payment. Rows registered before the scripts and leaves were
 * stored get them derived once (checked against the stored address) and saved.
 */
async function watchedContract(row: WatchRow): Promise<WatchedContract | null> {
  if (!row.contractAddress || !row.contractParams) return null;
  const params = JSON.parse(row.contractParams) as PaymentParams;
  let disputeScript = row.disputeScript;
  let leaves = row.contractLeaves ? (JSON.parse(row.contractLeaves) as ContractLeaves) : null;
  if (!disputeScript || !leaves) {
    const derived = await deriveContract(params, await getOperatorInfo());
    if (derived.address !== row.contractAddress) {
      console.error("[sync] stored address does not derive from the stored params", row.id);
      return null;
    }
    disputeScript = derived.disputeScript;
    leaves = derived.leaves;
    await db.payment.update({
      where: { id: row.id },
      data: { disputeScript, contractLeaves: JSON.stringify(leaves) },
    });
  }
  return { params, openScript: addressToScript(row.contractAddress), disputeScript, leaves };
}

/** Where a spend of the payment's coin takes it, by the function that spent it. */
const NEXT: Partial<Record<PaymentStatus, Partial<Record<SpendFunction, PaymentStatus>>>> = {
  paid: { release: "released", claim: "released", refund: "refunded", dispute: "disputed" },
  disputed: { arbitrate: "resolved", fallback: "resolved", refund: "refunded" },
};

async function advance(
  row: WatchRow,
  contract: WatchedContract,
  coinsByScript: Map<string, IndexedCoin[]>,
  now: Date
): Promise<SyncResult> {
  const transitions: Transition[] = [];
  const pending: PendingSpend[] = [];
  const openCoins = coinsByScript.get(contract.openScript) ?? [];
  const all = [...openCoins, ...(coinsByScript.get(contract.disputeScript) ?? [])];
  const { params } = contract;

  // Coins below the funded predicate are refunded by `bounce` (Task 2.9), whatever the status.
  for (const coin of openCoins) {
    if (!spent(coin) && !isFunded(params, coin.value)) {
      pending.push({ paymentId: row.id, action: "bounce", coin: outpoint(coin) });
    }
  }

  let status = row.status;
  let coinRef = row.coinOutpoint;
  let txids = row.txids ? (JSON.parse(row.txids) as string[]) : [];

  // 1. Funding: the first coin the contract counts as funded (each coin judged on its own, as the
  // contract judges it). A late payment (`expired`) is still a payment (Review Focus 3).
  if (status === "awaiting_payment" || status === "expired") {
    const funded = openCoins
      .filter((coin) => isFunded(params, coin.value))
      .sort(
        (a, b) =>
          a.createdAt.getTime() - b.createdAt.getTime() || outpoint(a).localeCompare(outpoint(b))
      );
    const coin = funded[0];
    if (!coin) return { transitions, pending };
    txids = appendTxid(txids, coin.txid);
    const won = await transition(row.id, status, "paid", {
      paidAt: coin.createdAt,
      paidAmount: coin.value,
      coinOutpoint: outpoint(coin),
      vtxoExpiresAt: coin.expiresAt ?? null,
      txids: JSON.stringify(txids),
    });
    if (!won) return { transitions, pending };
    transitions.push({ paymentId: row.id, from: status, to: "paid", at: now, txid: coin.txid });
    status = "paid";
    coinRef = outpoint(coin);
  }

  // 2. Follow the payment's coin: its spends, renewals and the disputed coin.
  for (let step = 0; step < MAX_STEPS && (status === "paid" || status === "disputed"); step++) {
    const coin = all.find((c) => outpoint(c) === coinRef);
    if (!coin) break; // not indexed yet

    if (!spent(coin)) {
      const patch: Prisma.PaymentUpdateManyMutationInput = {};
      if (coin.expiresAt && coin.expiresAt.getTime() !== row.vtxoExpiresAt?.getTime()) {
        patch.vtxoExpiresAt = coin.expiresAt;
      }
      if (coin.isSwept && row.flag !== "swept") patch.flag = "swept";
      if (Object.keys(patch).length > 0) {
        await db.payment.updateMany({
          where: { id: row.id, status, coinOutpoint: coinRef },
          data: patch,
        });
      }
      const ref = outpoint(coin);
      if (status === "paid" && row.claimAt && row.claimAt <= now) {
        pending.push({ paymentId: row.id, action: "claim", coin: ref });
      }
      if (status === "disputed" && row.arbitrateBy && row.arbitrateBy <= now) {
        pending.push({ paymentId: row.id, action: "fallback", coin: ref });
      }
      if (
        coin.expiresAt &&
        coin.expiresAt.getTime() - params.renewalWindow * 1000 <= now.getTime()
      ) {
        pending.push({ paymentId: row.id, action: "renew", coin: ref });
      }
      break;
    }

    if (coin.arkTxId) {
      const fn = await classifyArkadeTx(contract, coin);
      const to: PaymentStatus | undefined = fn === "unknown" ? undefined : NEXT[status]?.[fn];
      if (fn === "unknown" || !to) {
        console.warn("[sync] unclassified spend", row.id, coin.arkTxId, fn);
        break;
      }
      txids = appendTxid(txids, coin.arkTxId);
      const patch: Prisma.PaymentUpdateManyMutationInput = { txids: JSON.stringify(txids) };
      if (to === "disputed") {
        // `dispute` pays the whole coin to output 0, the disputed contract's coin.
        coinRef = `${coin.arkTxId}:0`;
        patch.coinOutpoint = coinRef;
      } else {
        patch.settledAt = now;
      }
      if (to === "resolved") patch.verdict = fn;
      const won = await transition(row.id, status, to, patch);
      if (!won) break;
      transitions.push({
        paymentId: row.id,
        from: status,
        to,
        at: now,
        txid: coin.arkTxId,
        spend: fn,
      });
      status = to;
      continue;
    }

    if (coin.settledBy) {
      const successors = all.filter((c) => c.script === coin.script);
      if (classifySpend(contract, coin, { kind: "batch", successors }) !== "renew") break;
      const next = renewedCoin(contract, coin, successors)!;
      const { count } = await db.payment.updateMany({
        where: { id: row.id, status, coinOutpoint: coinRef },
        data: {
          coinOutpoint: outpoint(next),
          vtxoExpiresAt: next.expiresAt ?? null,
          lastRenewedAt: now,
        },
      });
      if (count === 0) break;
      coinRef = outpoint(next);
      continue;
    }

    break; // spent otherwise (e.g. unrolled): nothing the watcher can classify
  }

  return { transitions, pending };
}

async function classifyArkadeTx(
  contract: WatchedContract,
  coin: IndexedCoin
): Promise<SpendFunction | "unknown"> {
  const { txs } = await getIndexer().getVirtualTxs([coin.arkTxId!]);
  for (const psbt of txs) {
    const fn = classifySpend(contract, coin, { kind: "arkade-tx", psbt });
    if (fn !== "unknown") return fn;
  }
  return "unknown";
}
