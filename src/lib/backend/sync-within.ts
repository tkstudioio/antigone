import "server-only";

import {
  SYNC_TIMEOUT_MS,
  addFlags,
  loadRows,
  syncRows,
  type ReadReport,
  type SyncResult,
} from "@/lib/backend/mutations-sync";
import { recordReads, takeTurn } from "@/lib/backend/watch-list";
import { planSync, type WatchItem } from "@/lib/sync-order";
import { within } from "@/lib/within";

/** Chunks synced at the same time: small chunks then cost no throughput. */
const SYNC_CONCURRENCY = 4;
/** Reads in a row that were not whole (one per tick, so 2 hours) before the flag `unreadable`. */
export const UNREADABLE_AFTER = 8;
/** How long past the deadline the chunks in flight are waited for. */
export const SYNC_GRACE_MS = 5_000;

export type WithinResult = SyncResult & {
  /** How many payments had their coins read. */
  synced: number;
};

/**
 * Sync `items` in their order under a time budget: a chunk at a time (`planSync`), loaded when its
 * turn comes, none started past `deadline` (epoch ms), each aborted after {@link SYNC_TIMEOUT_MS} or
 * `graceMs` past the deadline. The payments not reached, or given up, are reported in `skipped`,
 * like those whose coins could not be read. What a chunk given up may still write is safe (every
 * write is a compare-and-set, with its event); what it lists is left to the next run.
 *
 * The payments that were hard to read last time go one by one through a worker of their own, joined
 * by one other when the chunks are done: however many they are, the chunks lose nothing to them.
 *
 * `turns` (the tick) moves each payment to the back of the tick's queue as its chunk starts, so one
 * that fails, or kills the run, does not come first again next time. It also counts the reads that
 * were not whole, in a row: from the first one the payment is `troubled`, and {@link UNREADABLE_AFTER}
 * raise its flag. When nothing at all could be read the indexer is down, and nobody is blamed.
 */
export async function syncWithin(
  items: WatchItem[],
  now: Date,
  deadline: number,
  options: { graceMs?: number; turns?: boolean } = {}
): Promise<WithinResult> {
  const giveUpAt = deadline + (options.graceMs ?? SYNC_GRACE_MS);
  const result: WithinResult = { transitions: [], pending: [], skipped: [], synced: 0 };
  const { chunks, troubled } = planSync(items);
  const reads: ReadReport = { whole: [], troubled: [], answered: false };
  const syncChunk = async (ids: string[], ms: number) => {
    try {
      if (options.turns) await takeTurn(ids, now);
      // In a random order: when a few slow payments use up the chunk's time, it is not always the
      // same ones that go without.
      const rows = (await loadRows(ids))
        .map((row) => ({ row, key: Math.random() }))
        .sort((a, b) => a.key - b.key)
        .map(({ row }) => row);
      const one = await syncRows(rows, now, ms);
      reads.whole.push(...one.whole);
      reads.troubled.push(...one.troubled);
      reads.answered ||= one.answered;
      return one;
    } catch (error) {
      console.error("[sync] cannot sync a chunk", error);
      return null;
    }
  };
  const work = async (queue: string[][]) => {
    for (let chunk = queue.shift(); chunk; chunk = queue.shift()) {
      const left = Math.min(SYNC_TIMEOUT_MS, giveUpAt - Date.now());
      const one =
        Date.now() < deadline
          ? // The sync keeps to its time by itself; the race also covers a database that hangs.
            await within<SyncResult | null>(syncChunk(chunk, left), left + 250, () => null)
          : null;
      if (!one) {
        result.skipped.push(...chunk);
        continue;
      }
      result.transitions.push(...one.transitions);
      result.pending.push(...one.pending);
      result.skipped.push(...one.skipped);
      result.synced += chunk.length - one.skipped.length;
    }
  };
  await Promise.all([
    work(troubled),
    work(chunks).then(() => work(troubled)),
    ...Array.from({ length: SYNC_CONCURRENCY - 1 }, () => work(chunks)),
  ]);
  if (options.turns) {
    try {
      const failing = await recordReads(reads);
      for (const { id, failures } of failing) {
        if (failures >= UNREADABLE_AFTER) await addFlags(id, ["unreadable"]);
      }
    } catch (error) {
      console.error("[sync] cannot record the reads", error);
    }
  }
  if (result.skipped.length > 0) {
    console.warn(`[sync] ${result.skipped.length} of ${items.length} payments not read`);
  }
  return result;
}
