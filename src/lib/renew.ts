import "server-only";

import { renewPending, type SpendPorts, type SpendResult } from "@/lib/backend/mutations-spends";
import { watchedRows, type PendingSpend, type Transition } from "@/lib/backend/mutations-sync";
import { syncWithin } from "@/lib/backend/sync-within";

/**
 * How long, from the start of a run, the renewal job may start renewals. The route's
 * `maxDuration` is 300 s: the headroom is for a renewal already forfeiting when the deadline
 * falls, which the SDK finishes rather than aborts.
 */
export const RENEW_BUDGET_MS = 240_000;
/** How long, from the start of a run, the job may start syncing: the rest is for the renewals. */
export const RENEW_SYNC_BUDGET_MS = 60_000;

export type RenewReport = {
  /** Payments whose coins were read from the indexer. */
  watched: number;
  /** Status changes this run won (the sync is the tick's; each wrote its webhook event). */
  transitions: Transition[];
  /** Every keyless spend the sync listed (renewals, and the tick's, which hold their coins). */
  pending: PendingSpend[];
  /** What this run did with each renewal (`renewPending`). */
  renewals: SpendResult[];
};

/**
 * One run of the renewal job (R-P2-31, docs/lifecycle.md), `GET /api/internal/renew`: the tick's
 * sync over the same payments (`watchedRows`, `syncWithin`; overlapping runs are safe, every change
 * is a compare-and-set, and the sync flags `renew_overdue`), then `renewPending` with a deadline of
 * {@link RENEW_BUDGET_MS} from the start. The webhook events its transitions wrote are delivered by
 * the next tick; it expires no checkout.
 */
export async function runRenewals(
  now: Date,
  options: { ports?: SpendPorts } = {}
): Promise<RenewReport> {
  const started = Date.now();
  const rows = await watchedRows(now);
  const synced = await syncWithin(rows, now, started + RENEW_SYNC_BUDGET_MS);
  const due = synced.pending.some((p) => p.action === "renew");
  const renewals = due
    ? await renewPending(synced.pending, {
        deadline: started + RENEW_BUDGET_MS,
        ports: options.ports,
      })
    : { results: [] };
  return {
    watched: synced.synced,
    transitions: synced.transitions,
    pending: synced.pending,
    renewals: renewals.results,
  };
}
