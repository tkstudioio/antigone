import "server-only";

import { syncRows, type SyncResult, type WatchRow } from "@/lib/backend/mutations-sync";
import { syncOrder } from "@/lib/sync-order";

/** Payments handed to `syncRows` at a time (≤ 1,000 scripts, five indexer calls). */
const SYNC_CHUNK = 500;

/**
 * `syncRows` under a time budget: chunks in the order of `syncOrder`, none started past `deadline`
 * (epoch ms). The payments not reached are reported in `skipped`, like those whose indexer batch
 * failed: their coins are unknown in this run. `synced` counts the payments handed to the sync.
 */
export async function syncWithin(
  rows: WatchRow[],
  now: Date,
  deadline: number
): Promise<SyncResult & { synced: number }> {
  const result = {
    transitions: [],
    pending: [],
    skipped: [],
    synced: 0,
  } as SyncResult & { synced: number };
  for (const chunk of syncOrder(rows, SYNC_CHUNK)) {
    if (Date.now() >= deadline) {
      for (const row of chunk) result.skipped.push(row.id);
      continue;
    }
    const one = await syncRows(chunk, now);
    for (const t of one.transitions) result.transitions.push(t);
    for (const p of one.pending) result.pending.push(p);
    for (const id of one.skipped) result.skipped.push(id);
    result.synced += chunk.length;
  }
  if (result.synced < rows.length) {
    console.warn(`[sync] out of time: ${result.synced} of ${rows.length} payments synced`);
  }
  return result;
}
