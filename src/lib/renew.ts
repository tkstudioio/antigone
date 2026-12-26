import "server-only";

import { renewPending, type SpendPorts, type SpendResult } from "@/lib/backend/mutations-spends";
import { storedRenewals, type PendingSpend, type Transition } from "@/lib/backend/mutations-sync";
import { syncWithin } from "@/lib/backend/sync-within";
import { renewalPage, reviewWatchList } from "@/lib/backend/watch-list";

/**
 * How long, from the start of a run, the renewal job may start renewals. The route's
 * `maxDuration` is 300 s: the headroom is for a renewal already forfeiting when the deadline
 * falls, which the SDK finishes rather than aborts.
 */
export const RENEW_BUDGET_MS = 240_000;
/** How long, from the start of a run, the job may start syncing: the rest is for the renewals. */
export const RENEW_SYNC_BUDGET_MS = 60_000;

export type RenewReport = {
  /** Payments on the watch list (all of them; the tick follows those with nothing to renew). */
  watched: number;
  /** Payments whose coins this run read. */
  covered: number;
  /** Payments this run should have read and did not. Their known coins are renewed all the same. */
  deferred: number;
  /** Status changes this run won (the sync is the tick's; each wrote its webhook event). */
  transitions: Transition[];
  /** Every keyless spend the sync listed (renewals, and the tick's, which hold their coins). */
  pending: PendingSpend[];
  /** What this run did with each renewal (`renewPending`). */
  renewals: SpendResult[];
};

/**
 * One run of the renewal job (R-P2-31, docs/lifecycle.md), `GET /api/internal/renew`: the tick's
 * sync (`syncWithin`; overlapping runs are safe, every change is a compare-and-set, and the sync
 * flags `renew_overdue`) over every payment with a coin in its renewal window, whatever the tick
 * has read lately, plus the money the tick has not read for too long (`renewalPage`). It does not
 * touch the tick's queue. A coin in its window whose payment could not be read is still renewed,
 * from what the database knows of it (`storedRenewals`). Then `renewPending` with a deadline of
 * {@link RENEW_BUDGET_MS} from the start. The webhook events its transitions wrote are delivered by
 * the next tick; it expires no checkout.
 */
export async function runRenewals(
  now: Date,
  options: { ports?: SpendPorts; syncBudgetMs?: number } = {}
): Promise<RenewReport> {
  const started = Date.now();
  const page = await renewalPage(now);
  const synced = await syncWithin(
    page.items,
    now,
    started + (options.syncBudgetMs ?? RENEW_SYNC_BUDGET_MS)
  );
  const watched = await reviewWatchList(now, "renew");
  const inWindow = new Set(page.items.filter((i) => i.tier === "due").map((i) => i.id));
  const unread = synced.skipped.filter((id) => inWindow.has(id));
  const pending = [...synced.pending, ...(await storedRenewals(unread, now))];
  const renewals = pending.some((p) => p.action === "renew")
    ? await renewPending(pending, {
        deadline: started + RENEW_BUDGET_MS,
        ports: options.ports,
      })
    : { results: [] };
  return {
    watched,
    covered: synced.synced,
    deferred: page.due - synced.synced,
    transitions: synced.transitions,
    pending,
    renewals: renewals.results,
  };
}
