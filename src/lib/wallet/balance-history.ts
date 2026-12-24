import type { Activity } from "@/lib/wallet/activity";

/**
 * The balance over time, rebuilt in the browser: the SDK keeps no past balances, so it walks the
 * history backwards from today's balance. Pure, unit-tested.
 */

export type BalancePoint = { at: number; balance: number };

export type BalanceRange = "7d" | "30d" | "90d" | "all";

const DAY = 24 * 60 * 60 * 1000;
const RANGE_DAYS: Record<Exclude<BalanceRange, "all">, number> = { "7d": 7, "30d": 30, "90d": 90 };

/**
 * The balance from the start of `range` to `now`, oldest first: the opening balance, one point per
 * transaction (the balance right after it) and `current` at `now`. Between two points the balance
 * is that of the earlier one. An unconfirmed deposit is not in the balance yet, so it is skipped.
 */
export function balanceHistory(
  activities: readonly Activity[],
  current: number,
  range: BalanceRange,
  now: number
): BalancePoint[] {
  const moves = activities
    .filter((a) => !(a.kind === "deposit" && a.pending))
    .map((a) => ({ at: Math.min(a.createdAt, now), delta: a.incoming ? a.amount : -a.amount }))
    .sort((a, b) => b.at - a.at);
  const from =
    range === "all" ? Math.min(moves.at(-1)?.at ?? now, now - DAY) : now - RANGE_DAYS[range] * DAY;

  const points: BalancePoint[] = [{ at: now, balance: current }];
  let balance = current;
  for (const move of moves) {
    if (move.at < from) break;
    points.push({ at: move.at, balance: Math.max(0, balance) });
    balance -= move.delta;
  }
  points.push({ at: from, balance: Math.max(0, balance) });
  return points.reverse();
}

/** The balance at a moment: that of the last point at or before it. */
export function balanceAt(points: readonly BalancePoint[], at: number): number {
  return (points.findLast((p) => p.at <= at) ?? points[0])?.balance ?? 0;
}

/** The top of the axis: the next round number (1, 2, 2.5 or 5 times a power of ten) above `max`. */
export function axisMax(max: number): number {
  if (max <= 100) return 100;
  const power = 10 ** Math.floor(Math.log10(max));
  return ([1, 2, 2.5, 5].find((step) => step * power >= max) ?? 10) * power;
}
