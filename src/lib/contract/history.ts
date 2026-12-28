import type { Arkade, VirtualCoin } from "@arkade-os/sdk";
import {
  arkTxIdOf,
  carriesAsset,
  classifySpend,
  contractOfScript,
  renewalOf,
  type SpendFunction,
  type WatchedCoin,
  type WatchedContract,
} from "./classify";
import {
  MIN_RECEIVED_LIFETIME_MS,
  PaymentCoinError,
  byAge,
  outpointOf,
  type PaymentCoin,
} from "./coins";
import type { DerivedContract } from "./derive";
import type { PaymentParams } from "./params";
import { isCoinSpent, isFundedValue, isStranded, type ContractName } from "./spend";

// Every coin ever at a payment's two scripts and what became of it, as a browser establishes it from
// the operator's indexer with the watcher's own rules (`classifySpend`, `renewalOf`): a status the
// gateway reports is never an input. NO server-only import.

/**
 * What became of a coin. `renew`: its renewal is in the list. A spend function: the Arkade
 * transaction that spent it was read and classified. `unknown`: spent, but by what is not (yet)
 * known, so it proves nothing.
 */
export type CoinFate = "live" | "expired" | "unrolled" | "asset" | "unknown" | SpendFunction;

type HistoryCoin = WatchedCoin &
  Pick<VirtualCoin, "createdAt"> &
  Partial<Pick<VirtualCoin, "expiresAt" | "isSwept" | "isUnrolled" | "isSpent">>;

export type PastCoin<C extends HistoryCoin = VirtualCoin> = {
  coin: C;
  at: ContractName;
  fate: CoinFate;
  /** When the money first reached the scripts: the creation of the coin this one was renewed from. */
  firstSeenMs: number;
  /** Whether it carries (or carried) the payment, as the contract counts it. */
  funded: boolean;
};

export type ContractScripts = { params: PaymentParams; derived: DerivedContract };

const watched = ({ params, derived }: ContractScripts): WatchedContract => ({
  params,
  openScript: derived.script,
  disputeScript: derived.disputeScript,
  leaves: derived.leaves,
});

function fateOf(
  contract: WatchedContract,
  coin: HistoryCoin,
  all: HistoryCoin[],
  txs: ReadonlyMap<string, string>,
  nowMs: number
): CoinFate {
  if (carriesAsset(coin)) return "asset";
  if (coin.isUnrolled) return "unrolled";
  if (coin.arkTxId) {
    const psbt = txs.get(coin.arkTxId);
    return psbt ? classifySpend(contract, coin, { kind: "arkade-tx", psbt }) : "unknown";
  }
  if (coin.settledBy) return classifySpend(contract, coin, { kind: "batch", successors: all });
  if (isCoinSpent(coin)) return "unknown";
  if (coin.isSwept || (coin.expiresAt && coin.expiresAt.getTime() <= nowMs)) return "expired";
  return "live";
}

/** The earliest coin `coin` could be a renewal of, followed back to the first. */
function firstSeen(contract: WatchedContract, coin: HistoryCoin, all: HistoryCoin[]): number {
  const seen = new Set([outpointOf(coin)]);
  let current = coin;
  let earliest = coin.createdAt.getTime();
  for (;;) {
    const before = all.find((c) => {
      if (!c.settledBy || seen.has(outpointOf(c))) return false;
      const renewal = renewalOf(contract, c, all);
      const next =
        renewal.kind === "renewed"
          ? [renewal.coin]
          : renewal.kind === "ambiguous"
            ? renewal.candidates // it may be this one: count the older time
            : [];
      return next.some((n) => outpointOf(n) === outpointOf(current));
    });
    if (!before) return earliest;
    seen.add(outpointOf(before));
    earliest = Math.min(earliest, before.createdAt.getTime());
    current = before;
  }
}

/** Pure: the payment's coins, oldest first. `txs`: the spending Arkade transactions by id (PSBT). */
export function buildHistory<C extends HistoryCoin>(
  scripts: ContractScripts,
  vtxos: C[],
  txs: ReadonlyMap<string, string>,
  nowMs = Date.now()
): PastCoin<C>[] {
  const contract = watched(scripts);
  return vtxos
    .flatMap((coin) => {
      const at = contractOfScript(contract, coin.script);
      if (!at) return [];
      const funded = isFundedValue(scripts.params, coin.value) && !carriesAsset(coin);
      return [
        {
          coin,
          at,
          fate: fateOf(contract, coin, vtxos, txs, nowMs),
          // Dust is never traced back: anyone can send a lot of it.
          firstSeenMs: funded ? firstSeen(contract, coin, vtxos) : coin.createdAt.getTime(),
          funded,
        },
      ];
    })
    .sort((a, b) => byAge(a.coin, b.coin));
}

/** Read the history from the operator's indexer, the spending transactions of funded coins included. */
export async function readContractHistory(
  client: Arkade,
  scripts: ContractScripts
): Promise<PastCoin[]> {
  const indexer = client.indexer;
  if (!indexer) throw new Error("No Arkade indexer");
  const { vtxos } = await indexer.getVtxos({
    scripts: [scripts.derived.script, scripts.derived.disputeScript],
  });
  const ids = [
    ...new Set(
      vtxos.flatMap((c) => (c.arkTxId && isFundedValue(scripts.params, c.value) ? [c.arkTxId] : []))
    ),
  ];
  const txs = new Map<string, string>();
  if (ids.length > 0) {
    // Without them the spends stay `unknown`: nothing is concluded, the live coins are still right.
    const answer = await indexer.getVirtualTxs(ids).catch(() => ({ txs: [] as string[] }));
    for (const psbt of answer.txs) {
      const id = arkTxIdOf(psbt);
      if (id) txs.set(id, psbt);
    }
  }
  return buildHistory(scripts, vtxos, txs);
}

/** The coins that can be spent now. */
export function liveOf<C extends HistoryCoin>(history: PastCoin<C>[]): PaymentCoin<C>[] {
  return history.filter((c) => c.fate === "live").map(({ coin, at }) => ({ coin, at }));
}

/** The oldest funded coin put on-chain with the money still in it (`isStranded`), or null. */
export function strandedOf<C extends HistoryCoin>(history: PastCoin<C>[]): C | null {
  return history.find((c) => c.funded && isStranded(c.coin))?.coin ?? null;
}

/**
 * Whether the payment's own coin was put on-chain: the one the gateway follows (`followed`), even with
 * another funded coin still live beside it; or, when that one is not known, all that is left of it.
 */
export function isOwnCoinStranded<C extends HistoryCoin>(
  history: PastCoin<C>[],
  followed: string | null
): boolean {
  const own = history.find((c) => outpointOf(c.coin) === followed);
  if (own && isStranded(own.coin)) return true;
  return strandedOf(history) !== null && !history.some((c) => c.funded && c.fate === "live");
}

export type Received = {
  /** `held`: the whole amount sits in the contract; `settled`: it was there and paid out. */
  state: "held" | "settled" | "none";
  /** The money the network shows is older than `sinceMs`: another sale's. */
  old: boolean;
};

/**
 * Whether the customer paid the whole amount after `sinceMs`. `held` needs a live open coin with
 * enough life left for the watcher to count it; `settled` one spent by `release` or `claim`, read
 * and classified. Anything else (unrolled, renewed without its new coin, spent by an unread
 * transaction, disputed, refunded, swept) is not a payment to hand goods over for.
 */
export function receivedState<C extends HistoryCoin>(
  history: PastCoin<C>[],
  params: PaymentParams,
  sinceMs: number,
  nowMs = Date.now()
): Received {
  const paid = history.filter(
    ({ coin, at, fate }) =>
      at === "open" &&
      coin.value >= params.amount &&
      (fate === "release" ||
        fate === "claim" ||
        (fate === "live" && (coin.expiresAt?.getTime() ?? 0) - nowMs >= MIN_RECEIVED_LIFETIME_MS))
  );
  const fresh = paid.filter((c) => c.firstSeenMs >= sinceMs);
  if (fresh.length === 0) return { state: "none", old: paid.length > 0 };
  return { state: fresh.some((c) => c.fate === "live") ? "held" : "settled", old: false };
}

/** The spends that end a payment: after one of them, another funded coin there is an extra. */
const ENDS: readonly CoinFate[] = [
  "release",
  "claim",
  "refund",
  "partialRefund",
  "arbitrate",
  "fallback",
];

/** The coins the network shows were paid out or given back, whatever the gateway still lists. */
export function endedOf<C extends HistoryCoin>(history: PastCoin<C>[]): string[] {
  return history.filter((c) => ENDS.includes(c.fate)).map((c) => outpointOf(c.coin));
}

/**
 * An EXTRA coin (a second payment) the gateway lists. It is one only if the network shows another
 * funded coin that is the payment: still live, or ended by a spend of the contract. A lone funded
 * coin is the payment itself, whatever status the gateway reports, so a false "released" cannot make
 * the merchant refund the sale as a surplus.
 */
export function pickExtraCoin<C extends HistoryCoin>(
  history: PastCoin<C>[],
  outpoint: string
): PaymentCoin<C> {
  const found = history.find((c) => outpointOf(c.coin) === outpoint);
  if (!found || found.fate !== "live") {
    throw new PaymentCoinError("none", "This extra payment is no longer there");
  }
  const another = history.some(
    (c) => c !== found && c.funded && (c.fate === "live" || ENDS.includes(c.fate))
  );
  if (!another) {
    throw new PaymentCoinError(
      "not-extra",
      "The network shows only one payment here: this is the payment itself, not an extra one"
    );
  }
  return { coin: found.coin, at: found.at };
}

/** Whether a funded coin ever reached either script: then nobody must be asked to pay (again). */
export function everFunded(history: Pick<PastCoin, "funded">[]): boolean {
  return history.some((c) => c.funded);
}

/**
 * Whether a funded coin is, or was, in the disputed contract. Only then are a dispute's parameters
 * (its keys and payees) those of a real payment: otherwise the gateway could have invented them.
 */
export function provesDispute(history: Pick<PastCoin, "funded" | "at">[]): boolean {
  return history.some((c) => c.at === "disputed" && c.funded);
}

/** The spends that end a dispute. */
export type DisputeEnd = Extract<
  SpendFunction,
  "arbitrate" | "fallback" | "refund" | "partialRefund"
>;
const isDisputeEnd = (fate: CoinFate): fate is DisputeEnd =>
  fate === "arbitrate" || fate === "fallback" || fate === "refund" || fate === "partialRefund";

/** Whether a funded coin sits in the disputed contract now, also when there are several. */
export const disputeHeld = (history: Pick<PastCoin, "at" | "funded" | "fate">[]): boolean =>
  history.some((c) => c.at === "disputed" && c.funded && c.fate === "live");

/**
 * How the dispute ended: the spend that took the funded coin out of the disputed contract. With
 * several coins, the end of the one the gateway follows (`followed`), else the one they all share.
 * Null while one is still there, or when how it left is not known.
 */
export function disputeEndOf<C extends HistoryCoin>(
  history: PastCoin<C>[],
  followed: string | null
): DisputeEnd | null {
  if (disputeHeld(history)) return null;
  const disputed = history.filter((c) => c.at === "disputed" && c.funded && c.fate !== "renew");
  const own = disputed.find((c) => outpointOf(c.coin) === followed);
  const fates = new Set((own ? [own] : disputed).map((c) => c.fate));
  const [fate] = fates;
  return fates.size === 1 && isDisputeEnd(fate) ? fate : null;
}

/**
 * The Arkade transaction that put the payment on hold: the `dispute` that spent a funded open coin.
 * Not the disputed coin's own txid, which a renewal replaces with a commitment. With several, the
 * one that created `disputed`. Null when it cannot be read.
 */
export function disputeTxidOf<C extends HistoryCoin>(
  history: PastCoin<C>[],
  disputed: { txid: string }
): string | null {
  const ids = history.flatMap((c) =>
    c.at === "open" && c.fate === "dispute" && c.coin.arkTxId ? [c.coin.arkTxId] : []
  );
  if (ids.includes(disputed.txid)) return disputed.txid;
  return ids.length === 1 ? ids[0] : null;
}
