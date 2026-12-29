import "server-only";

// What a late payment was worth when it was detected (docs/lifecycle.md#late-payments): a signed rate
// stored beside the payment, for the merchant to read. It decides nothing, so it is taken by the tick,
// after and apart from the transition that found the money, and a failure here leaves the flag alone.

import { db } from "@/db";
import { fixRate } from "@/lib/backend/rates";
import { CURRENCIES } from "@/lib/rate/money";
import { within } from "@/lib/within";

/**
 * How long after its detection a late payment still gets a rate: four ticks, so a short outage of the
 * oracle does not lose it, and no more, since a later price is not what it was worth then.
 */
export const LATE_RATE_WINDOW_MS = 60 * 60 * 1000;

const LATE_AND_UNRATED = {
  currency: { not: null },
  lateRate: null,
  // No other flag holds this word (src/lib/payment-flags.ts). "Not null" is what lets the query use
  // the partial index idx_payment_late_unrated.
  flags: { not: null, contains: "late" },
};

const failed = (error: unknown) =>
  console.warn(
    "[late rate] not recorded:",
    error instanceof Error ? error.message : "unknown error"
  );

/** The priced payments found late in the last {@link LATE_RATE_WINDOW_MS} that have no rate yet. */
export async function lateRatesDue(now: Date): Promise<string[]> {
  const rows = await db.payment.findMany({
    where: {
      ...LATE_AND_UNRATED,
      // Written with the transition to `paid`: when the money was detected.
      webhookEvents: {
        some: {
          type: "payment.paid",
          createdAt: { gt: new Date(now.getTime() - LATE_RATE_WINDOW_MS) },
        },
      },
    },
    select: { id: true },
  });
  return rows.map((row) => row.id);
}

async function record(paymentIds: string[], deadlineMs: number): Promise<void> {
  const rows = await db.payment.findMany({
    where: { ...LATE_AND_UNRATED, id: { in: paymentIds } },
    select: { id: true, currency: true },
  });
  // Each currency to its end: one that cannot be read must not leave the other's write behind.
  const results = await Promise.allSettled(
    CURRENCIES.map(async (currency) => {
      const ids = rows.filter((row) => row.currency === currency).map((row) => row.id);
      if (ids.length === 0 || Date.now() >= deadlineMs) return;
      const rate = JSON.stringify(await fixRate(currency));
      // Raw SQL: it must not move `updated_at`, the admin's date of a dispute.
      await db.$executeRaw`
        UPDATE payment SET late_rate = ${rate} WHERE id = ANY(${ids}) AND late_rate IS NULL`;
    })
  );
  for (const result of results) if (result.status === "rejected") failed(result.reason);
}

/**
 * Stores one rate per currency on those of `paymentIds` that are priced, late and without one. Never
 * throws, and returns by `deadlineMs` (epoch ms) at the latest.
 */
export async function recordLateRates(paymentIds: string[], deadlineMs: number): Promise<void> {
  if (paymentIds.length === 0) return;
  await within(record(paymentIds, deadlineMs), deadlineMs - Date.now(), () =>
    failed(new Error("out of time"))
  ).catch(failed);
}

/** {@link recordLateRates} of those due, the whole, their selection included, within `budgetMs`. */
export async function recordDueLateRates(now: Date, budgetMs: number): Promise<void> {
  const deadline = Date.now() + budgetMs;
  const ids = await within(lateRatesDue(now), budgetMs, () => {
    failed(new Error("the selection ran out of time"));
    return [];
  });
  await recordLateRates(ids, deadline);
}
