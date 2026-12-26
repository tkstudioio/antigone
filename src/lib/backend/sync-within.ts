import "server-only";

import { loadRows, syncRows, type SyncResult } from "@/lib/backend/mutations-sync";
import { takeTurn } from "@/lib/backend/watch-list";
import { chunkItems, type WatchItem } from "@/lib/sync-order";
import { within } from "@/lib/within";

/** Chunks synced at the same time: small chunks then cost no throughput. */
const SYNC_CONCURRENCY = 4;
/** How long one chunk may take: its shared call, then reading its payments one by one. */
const CHUNK_TIMEOUT_MS = 20_000;
/** How long past the deadline the chunks in flight are waited for. */
export const SYNC_GRACE_MS = 5_000;

export type WithinResult = SyncResult & {
  /** How many payments had their coins read. */
  synced: number;
};

/**
 * Sync `items` in their order under a time budget: a chunk at a time (`chunkItems`), loaded when its
 * turn comes, none started past `deadline` (epoch ms), each aborted after {@link CHUNK_TIMEOUT_MS} or
 * `graceMs` past the deadline. The payments not reached, or given up, are reported in `skipped`,
 * like those whose coins could not be read. What a chunk given up may still write is safe (every
 * write is a compare-and-set, with its event); what it lists is left to the next run.
 *
 * `turns` (the tick) moves each payment to the back of the tick's queue as its chunk starts, so one
 * that fails, or kills the run, does not come first again next time.
 */
export async function syncWithin(
  items: WatchItem[],
  now: Date,
  deadline: number,
  options: { graceMs?: number; turns?: boolean } = {}
): Promise<WithinResult> {
  const giveUpAt = deadline + (options.graceMs ?? SYNC_GRACE_MS);
  const result: WithinResult = { transitions: [], pending: [], skipped: [], synced: 0 };
  const chunks = chunkItems(items);
  const syncChunk = async (ids: string[], signal: AbortSignal): Promise<SyncResult | null> => {
    try {
      if (options.turns) await takeTurn(ids, now);
      // In a random order: when a few slow payments use up the chunk's time, it is not always the
      // same ones that go without.
      const rows = (await loadRows(ids))
        .map((row) => ({ row, key: Math.random() }))
        .sort((a, b) => a.key - b.key)
        .map(({ row }) => row);
      return await syncRows(rows, now, signal);
    } catch (error) {
      console.error("[sync] cannot sync a chunk", error);
      return null;
    }
  };
  const worker = async () => {
    for (let chunk = chunks.shift(); chunk; chunk = chunks.shift()) {
      const left = Math.min(CHUNK_TIMEOUT_MS, giveUpAt - Date.now());
      const one =
        Date.now() < deadline
          ? // The signal ends the network reads; the race also covers a database that hangs.
            await within(syncChunk(chunk, AbortSignal.timeout(left)), left + 250, () => null)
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
  await Promise.all(Array.from({ length: SYNC_CONCURRENCY }, worker));
  if (result.skipped.length > 0) {
    console.warn(`[sync] ${result.skipped.length} of ${items.length} payments not read`);
  }
  return result;
}
