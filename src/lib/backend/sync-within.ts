import "server-only";

import { syncRows, type SyncResult, type WatchRow } from "@/lib/backend/mutations-sync";
import { syncOrder } from "@/lib/sync-order";
import { within } from "@/lib/within";

/**
 * Payments per `syncRows` call, the unit the deadline is checked at. A payment usually costs
 * nothing beyond its share of the call's `getVtxos` (~130 ms for ≤ 200 scripts), but one stuck at
 * a spend the watcher cannot classify reads that transaction again on every run, one after the
 * other: at ~130 ms each, a chunk of those takes about 3 s.
 */
export const SYNC_CHUNK = 25;
/** Chunks synced at the same time: small chunks then cost no throughput. */
const SYNC_CONCURRENCY = 4;
/** How long past the deadline the chunks in flight are waited for. */
export const SYNC_GRACE_MS = 5_000;

/**
 * `syncRows` under a time budget: chunks in the order of `syncOrder`, none started past `deadline`
 * (epoch ms) and none waited for beyond `graceMs` after it. The payments not reached, or whose
 * chunk was given up, are reported in `skipped`, like those whose indexer batch failed: their coins
 * are unknown in this run. A chunk given up may still finish in the background, which is safe
 * (every write is a compare-and-set, with its event); what it lists is left to the next run.
 * `synced` counts the payments whose chunk was synced in time.
 */
export async function syncWithin(
  rows: WatchRow[],
  now: Date,
  deadline: number,
  options: { graceMs?: number } = {}
): Promise<SyncResult & { synced: number }> {
  const giveUpAt = deadline + (options.graceMs ?? SYNC_GRACE_MS);
  const result: SyncResult & { synced: number } = {
    transitions: [],
    pending: [],
    skipped: [],
    synced: 0,
  };
  const chunks = syncOrder(rows, SYNC_CHUNK);
  const worker = async () => {
    for (let chunk = chunks.shift(); chunk; chunk = chunks.shift()) {
      const one =
        Date.now() < deadline
          ? await within<SyncResult | null>(syncRows(chunk, now), giveUpAt - Date.now(), () => null)
          : null;
      if (!one) {
        result.skipped.push(...chunk.map((row) => row.id));
        continue;
      }
      result.transitions.push(...one.transitions);
      result.pending.push(...one.pending);
      result.skipped.push(...one.skipped);
      result.synced += chunk.length;
    }
  };
  await Promise.all(Array.from({ length: SYNC_CONCURRENCY }, worker));
  if (result.synced < rows.length) {
    console.warn(`[sync] out of time: ${result.synced} of ${rows.length} payments synced`);
  }
  return result;
}
