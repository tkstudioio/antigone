import "server-only";

import {
  pruneExpiredChallenges,
  pruneRateLimits,
  pruneSignedActions,
} from "@/lib/backend/mutations-prune";

/** Rows per delete statement. */
export const PRUNE_BATCH = 1_000;
/** No delete is started later than this after the run began. */
export const PRUNE_BUDGET_MS = 40_000;

export type PruneReport = { rateLimits: number; challenges: number; signedActions: number };

const TASKS = [
  ["rateLimits", pruneRateLimits],
  ["challenges", pruneExpiredChallenges],
  ["signedActions", pruneSignedActions],
] as const;

/**
 * One run of the prune job: a batch of each table in turn until all are done or the budget is
 * spent, so one large backlog does not starve the others. A table that fails is logged and left to
 * the next run.
 */
export async function runPrune(now: Date, batch = PRUNE_BATCH): Promise<PruneReport> {
  const report: PruneReport = { rateLimits: 0, challenges: 0, signedActions: 0 };
  const deadline = Date.now() + PRUNE_BUDGET_MS;
  let pending = [...TASKS];
  while (pending.length > 0 && Date.now() < deadline) {
    const more: typeof pending = [];
    for (const task of pending) {
      const [name, prune] = task;
      if (Date.now() >= deadline) break;
      try {
        const deleted = await prune(now, batch);
        report[name] += deleted;
        if (deleted >= batch) more.push(task);
      } catch (error) {
        console.error("[prune] failed", name, error);
      }
    }
    pending = more;
  }
  return report;
}
