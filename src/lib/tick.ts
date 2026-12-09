import "server-only";

import { db } from "@/db";
import {
  syncRows,
  transition,
  watchSelect,
  type PendingSpend,
  type Transition,
} from "@/lib/backend/mutations-sync";
import { deliverDue, type DeliveryReport } from "@/lib/webhooks/deliver";

export type TickReport = {
  /** Payments whose coins were read from the indexer. */
  watched: number;
  /** Status changes this run won, in order (each wrote its webhook event with it). */
  transitions: Transition[];
  /** Keyless spends due (bounce, claim, fallback, renew): Task 2.9 submits them. */
  pending: PendingSpend[];
  /** The webhook deliveries this run attempted (every due event, not only this run's). */
  webhooks: DeliveryReport;
};

/**
 * One run of the periodic tick (docs/lifecycle.md). Overlapping runs are safe: every status
 * change is a compare-and-set, so each one is won by exactly one run (Review Focus 5).
 *
 * 1. Sync every open payment against the indexer (`syncRows`, ≤ 200 scripts per call):
 *    `awaiting_payment`, `paid`, `disputed`, and `expired` payments with a contract until their
 *    `arbitrateBy` (a late payment still moves `expired → paid`, Review Focus 3), and any payment
 *    with extra coins at its address, whatever its status; an `expired` payment with a coin (an
 *    underpaid one) stays watched past `arbitrateBy` until that coin settles.
 * 2. Expire the checkouts still unpaid past `expiresAt` (`created`/`awaiting_payment → expired`),
 *    after the sync so a payment that just arrived is not expired first. A payment the sync skipped
 *    (its indexer batch failed) is not expired in this run: its coins are unknown.
 * 3. Deliver the due webhook events (`deliverDue`): those steps 1–2 just wrote, those the public
 *    sync wrote since the last run, and the retries that are due.
 */
export async function runTick(now: Date): Promise<TickReport> {
  const rows = await db.payment.findMany({
    where: {
      OR: [
        { status: { in: ["awaiting_payment", "paid", "disputed"] } },
        { status: "expired", contractAddress: { not: null }, arbitrateBy: { gt: now } },
        { extraCoins: { not: null } },
        // An unpaid payment with an (underpaid) coin: watched until that coin settles.
        { status: "expired", coinOutpoint: { not: null } },
      ],
    },
    select: watchSelect,
    orderBy: { createdAt: "asc" },
  });
  const synced = await syncRows(rows, now);
  const transitions = [...synced.transitions];

  const stale = await db.payment.findMany({
    where: { status: { in: ["created", "awaiting_payment"] }, expiresAt: { lte: now } },
    select: { id: true, status: true },
  });
  const skipped = new Set(synced.skipped);
  for (const { id, status } of stale) {
    if (skipped.has(id)) continue;
    if (await transition(id, status, "expired", {}, {}, { at: now })) {
      transitions.push({ paymentId: id, from: status, to: "expired", at: now });
    }
  }

  const webhooks = await deliverDue(now);
  return { watched: rows.length, transitions, pending: synced.pending, webhooks };
}
