import "server-only";

import { getIndexer, type CoinQuery, type IndexedCoin } from "@/lib/ark/indexer";
import { abortable } from "@/lib/within";

// Reads the coins at payments' scripts from the indexer, whatever anybody sent there. Every coin ever
// sent to an address stays in its history, and an unfunded one is bounced back to its sender, so
// history costs an attacker nothing: an address can be stuffed until reading it whole takes minutes.
// The paging is ours, bounded and checked for time between pages (the SDK's own goes on for up to
// 1,000 pages after its caller has given up), and an address too long to read whole is read by what
// matters: its unspent coins and the payment's known ones.

/** Scripts per indexer call (R3: one `getVtxos` answers ≤ 200 scripts in ~130 ms). */
export const SCRIPTS_PER_CALL = 200;
/** Coins per page (the SDK's own page size). */
export const COIN_PAGE = 500;
/** Pages of history read at most, for the payments sharing a call or for one on its own. */
export const HISTORY_PAGES = 4;
/** Pages of unspent coins read at most for one payment: 5,000 coins, each with somebody's sats. */
export const UNSPENT_PAGES = 10;
/** How long the shared call may take, all its pages together, and the most of the time it may use:
 * the payments may have to be read one by one after it. */
const SHARED_TIMEOUT_MS = 5_000;
const SHARED_SHARE = 0.35;
/** How long one payment on its own may take: its history, then its unspent and known coins. */
const ALONE_TIMEOUT_MS = 4_000;
/** Payments read on their own at the same time. */
const ALONE_CONCURRENCY = 4;
/** A payment's known coins looked up at most (its own, then its extra ones). */
const MAX_KNOWN = 100;

export type CoinTarget = {
  id: string;
  /** The scripts the payment's coins can be at. */
  scripts: string[];
  /** "txid:vout" of the coins the database knows of, the payment's own first. */
  known: string[];
};

export type CoinView = {
  coins: IndexedCoin[];
  /** Every coin ever sent to the scripts. Otherwise the unspent ones and the known ones. */
  whole: boolean;
  /** Some unspent or known coin may be missing: what is there is real, what is not may exist. */
  partial: boolean;
};

export type CoinReads = {
  views: Map<string, CoinView>;
  /** Tried on their own, with no answer. The payments in neither were not reached. */
  failed: string[];
};

const outpoint = (coin: { txid: string; vout: number }) => `${coin.txid}:${coin.vout}`;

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

/** The query's coins, page by page: `complete` unless it ran out of pages or time, or failed. */
async function readPages(
  query: CoinQuery,
  maxPages: number,
  signal: AbortSignal
): Promise<{ coins: IndexedCoin[]; complete: boolean; answered: boolean }> {
  const coins: IndexedCoin[] = [];
  let pageIndex = 0;
  let answered = false;
  try {
    for (let pages = 0; pages < maxPages; pages++) {
      signal.throwIfAborted();
      const { vtxos, page } = await abortable(
        getIndexer().getVtxos({ ...query, pageIndex, pageSize: COIN_PAGE }),
        signal
      );
      answered = true;
      coins.push(...vtxos.filter(isValidCoin));
      // The end as the SDK tells it: a cursor that does not move is the last page.
      if (!page || !(page.current < page.total) || !(page.next > pageIndex)) {
        return { coins, complete: true, answered };
      }
      pageIndex = page.next;
    }
  } catch (error) {
    console.error("[sync] indexer getVtxos failed", error);
  }
  return { coins, complete: false, answered };
}

/** Coins by outpoint, "txid:vout"; those the indexer does not know are left out. */
export async function readOutpoints(refs: string[], signal: AbortSignal) {
  const outpoints = refs.map((ref) => {
    const [txid, vout] = ref.split(":");
    return { txid, vout: Number(vout) };
  });
  return readPages({ outpoints }, 1, signal);
}

/** One payment on its own, or null when the indexer tells nothing about it. */
async function readAlone(target: CoinTarget, signal: AbortSignal): Promise<CoinView | null> {
  const { scripts } = target;
  const limit = () => AbortSignal.any([signal, AbortSignal.timeout(ALONE_TIMEOUT_MS)]);
  const history = await readPages({ scripts }, HISTORY_PAGES, limit());
  if (history.complete) return { coins: history.coins, whole: true, partial: false };

  const known = target.known.slice(0, MAX_KNOWN);
  const rest = limit();
  const [unspent, named] = await Promise.all([
    readPages({ scripts, spendableOnly: true }, UNSPENT_PAGES, rest),
    known.length > 0 ? readOutpoints(known, rest) : { coins: [], complete: true, answered: false },
  ]);
  if (!unspent.answered && !named.answered) return null;
  // The part of the history read is left out: it says nothing about the rest.
  const coins = new Map([...unspent.coins, ...named.coins].map((c) => [outpoint(c), c]));
  return {
    coins: [...coins.values()],
    whole: false,
    partial: !unspent.complete || !named.complete,
  };
}

/**
 * The coins of every payment, for at most `timeoutMs`: what was read by then is kept. Payments share a
 * call; when it cannot be read whole one of them may be the cause, so each is read again on its own,
 * a few at a time, and one that never answers holds up only its own place. If none of the first few
 * answers, the indexer is what failed and the others are left.
 */
export async function readCoins(targets: CoinTarget[], timeoutMs: number): Promise<CoinReads> {
  const signal = AbortSignal.timeout(Math.max(0, Math.floor(timeoutMs)));
  const sharedMs = Math.floor(Math.min(SHARED_TIMEOUT_MS, Math.max(0, timeoutMs) * SHARED_SHARE));
  const reads: CoinReads = { views: new Map(), failed: [] };
  const alone: CoinTarget[] = [];

  const batches: CoinTarget[][] = [];
  let size = Infinity;
  for (const target of targets) {
    size += target.scripts.length;
    if (size > SCRIPTS_PER_CALL) {
      batches.push([]);
      size = target.scripts.length;
    }
    batches[batches.length - 1].push(target);
  }
  for (const batch of batches) {
    if (batch.length === 1) {
      alone.push(...batch);
      continue;
    }
    const { coins, complete } = await readPages(
      { scripts: [...new Set(batch.flatMap((t) => t.scripts))] },
      HISTORY_PAGES,
      AbortSignal.any([signal, AbortSignal.timeout(sharedMs)])
    );
    if (!complete) {
      alone.push(...batch);
      continue;
    }
    const byScript = Map.groupBy(coins, (coin) => coin.script);
    for (const { id, scripts } of batch) {
      const own = [...new Set(scripts)].flatMap((script) => byScript.get(script) ?? []);
      reads.views.set(id, { coins: own, whole: true, partial: false });
    }
  }

  let answered = false;
  const worker = async () => {
    for (let target = alone.shift(); target; target = alone.shift()) {
      if (signal.aborted || (!answered && reads.failed.length >= ALONE_CONCURRENCY)) return;
      const view = await readAlone(target, signal);
      if (view) {
        answered = true;
        reads.views.set(target.id, view);
      } else if (!signal.aborted) reads.failed.push(target.id);
    }
  };
  await Promise.all(Array.from({ length: ALONE_CONCURRENCY }, worker));
  return reads;
}
