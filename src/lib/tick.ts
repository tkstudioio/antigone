import "server-only";

import { db } from "@/db";
import { lateRatesDue, recordLateRates } from "@/lib/backend/late-rate";
import {
  submitPendingSpends,
  type SpendPorts,
  type SpendResult,
} from "@/lib/backend/mutations-spends";
import {
  transition,
  withStoredSpends,
  type PendingSpend,
  type Transition,
} from "@/lib/backend/mutations-sync";
import { syncWithin } from "@/lib/backend/sync-within";
import { reviewWatchList, watchPage } from "@/lib/backend/watch-list";
import type { PaymentStatus } from "@/lib/payment-status";
import { within } from "@/lib/within";
import {
  DELIVERY_TIMEOUT_MS,
  deliverDue,
  newDeliveryRun,
  type DeliveryReport,
  type DeliveryRun,
} from "@/lib/webhooks/deliver";

// Every budget runs from the start of the run and fits the route's `maxDuration`, 60 s.

/** How long the tick may keep starting syncs; the payments not reached wait for the next run. */
export const SYNC_BUDGET_MS = 25_000;
/** How long the tick may keep starting spends: the sync runs before, the rest alongside. */
export const SPEND_BUDGET_MS = 45_000;
/** How long the expiry pass may keep starting expiries. */
export const EXPIRE_BUDGET_MS = 45_000;
/** How long the tick may keep starting webhook attempts, each lasting at most the timeout. */
export const DELIVERY_BUDGET_MS = 50_000 - DELIVERY_TIMEOUT_MS;

/** The most the rates of late payments may take, their selection included. */
export const LATE_RATE_BUDGET_MS = 5_000;

/**
 * How long past its deadline a checkout whose coins nobody could read is expired all the same: a coin
 * found later still makes it paid (`expired → paid`).
 */
export const EXPIRE_UNREAD_AFTER_MS = 24 * 60 * 60 * 1000;
/** Checkouts expired per run, oldest deadline first; the rest wait for the next run. */
export const MAX_EXPIRED_PER_RUN = 2_000;
/** Checkouts the expiry pass reads at a time. */
export const EXPIRE_PAGE = 100;
/** Expiries written at the same time (each is its own database transaction). */
const EXPIRE_CONCURRENCY = 4;

export type TickReport = {
  /** Payments on the watch list, those not due for a look included. */
  watched: number;
  /** Payments whose coins this run read. */
  covered: number;
  /** Payments due for a look that this run did not read (page, time, indexer): the next ones do. */
  deferred: number;
  /** Status changes this run won, in order (each wrote its webhook event with it). */
  transitions: Transition[];
  /** Keyless spends due (bounce, claim, fallback, renew), as the sync listed them. */
  pending: PendingSpend[];
  /** What this run did with each claim, bounce and fallback (`submitPendingSpends`). */
  spends: SpendResult[];
  /**
   * Webhook events stored without a payload because their payment could not be read, or was changed in the
   * database: above 0 somebody must look (docs/data.md#encryption-at-rest).
   */
  unreadable: number;
  /** The webhook deliveries this run attempted (every due event, not only this run's). */
  webhooks: DeliveryReport;
};

/**
 * Expire the checkouts still unpaid past `expiresAt` (`created`/`awaiting_payment → expired`),
 * oldest first: at most `limit`, none started past `deadline` (epoch ms). One with a contract is
 * expired only once a sync has read its coins after its deadline (`lastSyncedAt`): until then a
 * payment may be there, unseen; but no longer than {@link EXPIRE_UNREAD_AFTER_MS}. Each is a
 * compare-and-set that writes its `payment.expired` event, so an overlapping run changes nothing. An
 * error leaves that payment for the next run and does not count towards `limit`: payments that fail every
 * time stay at the head of the queue, and must not use up everybody's turn.
 */
export async function expireStale(
  now: Date,
  options: { deadline: number; limit: number }
): Promise<Transition[]> {
  const { deadline, limit } = options;
  const won: Transition[] = [];
  let done = 0;
  let after: { id: string; expiresAt: Date } | null = null;
  while (done < limit && Date.now() < deadline) {
    const page: { id: string; status: PaymentStatus; expiresAt: Date }[] =
      await db.payment.findMany({
        where: {
          expiresAt: { lte: now },
          AND: [
            {
              OR: [
                { status: "created" },
                {
                  status: "awaiting_payment",
                  lastSyncedAt: { gte: db.payment.fields.expiresAt },
                },
                {
                  status: "awaiting_payment",
                  expiresAt: { lte: new Date(now.getTime() - EXPIRE_UNREAD_AFTER_MS) },
                },
              ],
            },
            ...(after
              ? [
                  {
                    OR: [
                      { expiresAt: { gt: after.expiresAt } },
                      { expiresAt: after.expiresAt, id: { gt: after.id } },
                    ],
                  },
                ]
              : []),
          ],
        },
        select: { id: true, status: true, expiresAt: true },
        orderBy: [{ expiresAt: "asc" }, { id: "asc" }],
        take: EXPIRE_PAGE,
      });
    for (let i = 0; i < page.length && done < limit && Date.now() < deadline;) {
      const chunk = page.slice(i, i + Math.min(EXPIRE_CONCURRENCY, limit - done));
      i += chunk.length;
      await Promise.all(
        chunk.map(async ({ id, status }) => {
          try {
            if (await transition(id, status, "expired", {}, {}, { at: now })) {
              won.push({ paymentId: id, from: status, to: "expired", at: now });
            }
            done++;
          } catch (error) {
            console.error("[tick] cannot expire", id, error);
          }
        })
      );
    }
    if (page.length < EXPIRE_PAGE) break;
    after = page[page.length - 1];
  }
  return won;
}

/** A step of the run that must not take the others down with it: its error is logged. */
const isolated = <T>(name: string, step: Promise<T>, fallback: T): Promise<T> =>
  step.catch((error) => {
    console.error(`[tick] ${name} failed`, error);
    return fallback;
  });

/** The rates of the late payments detected lately, within {@link LATE_RATE_BUDGET_MS}. */
async function lateRatesStep(now: Date): Promise<void> {
  const deadline = Date.now() + LATE_RATE_BUDGET_MS;
  const ids = await within(lateRatesDue(now), LATE_RATE_BUDGET_MS, () => []);
  await recordLateRates(ids, deadline);
}

/** `deliverDue` until nothing is due, no attempt started past `deadline` (epoch ms). */
async function deliverUntil(
  now: Date,
  deadline: number,
  report: DeliveryReport,
  run: DeliveryRun
): Promise<void> {
  const part = await deliverDue(now, { run, deadline });
  for (const key of Object.keys(report) as (keyof DeliveryReport)[]) report[key] += part[key];
}

/**
 * One run of the periodic tick (docs/lifecycle.md). Overlapping runs are safe: every status
 * change is a compare-and-set, so each one is won by exactly one run (Review Focus 5), and a
 * spend submitted twice fails harmlessly the second time.
 *
 * 1. Sync a page of the watch list against the indexer (`watchPage`, at most `TICK_PAGE` payments;
 *    `syncWithin`, within {@link SYNC_BUDGET_MS}): payments with money first, then the checkouts
 *    waiting for it, then the expired ones that may still be paid late, taking turns so that every
 *    payment is reached within a few runs whatever the others are. Money due that could not be read
 *    is still settled, from the coins the database knows of (`storedSpends`).
 * 2. Then, at the same time, so that none can starve another:
 *    - submit the `claim`, `bounce` and `fallback` spends the sync listed (`submitPendingSpends`,
 *      within {@link SPEND_BUDGET_MS} and the per-run cap). Renewals are left to the renewal job
 *      (`runRenewals`, `/api/internal/renew`). The next sync sees what the spends did;
 *    - deliver the due webhook events (`deliverDue`: those of this run, those the public sync wrote
 *      since the last one, and the retries that are due), within {@link DELIVERY_BUDGET_MS};
 *    - expire the checkouts still unpaid past `expiresAt` ({@link expireStale}, at most
 *      {@link MAX_EXPIRED_PER_RUN}), after the sync so a payment that just arrived is not expired
 *      first. A payment whose coins no sync has read since its deadline is not expired.
 * 3. Deliver the events the expiries wrote, if time is left; otherwise the next run does.
 *
 * Beside step 2, and waited for only at the end: store what the late priced payments were worth
 * (`recordLateRates`, at most {@link LATE_RATE_BUDGET_MS}), whichever sync found them.
 */
export async function runTick(
  now: Date,
  options: { spendPorts?: SpendPorts; syncBudgetMs?: number } = {}
): Promise<TickReport> {
  const started = Date.now();
  // Out of time or in error, the selection must not take the expiries and the webhooks with it.
  const page = await isolated("selection", watchPage(now), { items: [], due: 0 });
  const synced = await syncWithin(
    page.items,
    now,
    started + (options.syncBudgetMs ?? SYNC_BUDGET_MS),
    { turns: true }
  );
  // The money due that could not be read is settled from what the database knows of it.
  const due = new Set(page.items.filter((i) => i.tier === "due").map((i) => i.id));
  const unread = synced.skipped.filter((id) => due.has(id));
  const pending = await isolated(
    "stored spends",
    withStoredSpends(synced.pending, unread, now, (p) => p.action !== "renew"),
    synced.pending
  );
  const watched = await isolated("review", reviewWatchList(now, "tick"), page.due);

  // Renewals are the renew route's (`runRenewals`, R-P2-31): they wait for a batch.
  const txs = pending.filter((p) => p.action !== "renew");
  const webhooks = { attempted: 0, delivered: 0, retrying: 0, failed: 0, noEndpoint: 0, held: 0 };
  const delivery = newDeliveryRun();
  const deliveryDeadline = started + DELIVERY_BUDGET_MS;
  const money = Promise.all([
    txs.length > 0
      ? isolated(
          "spends",
          submitPendingSpends(txs, {
            deadline: started + SPEND_BUDGET_MS,
            ports: options.spendPorts,
          }),
          { results: [] }
        )
      : { results: [] },
    isolated(
      "expiry",
      expireStale(now, {
        deadline: started + EXPIRE_BUDGET_MS,
        limit: MAX_EXPIRED_PER_RUN,
      }),
      []
    ),
    isolated("delivery", deliverUntil(now, deliveryDeadline, webhooks, delivery), undefined),
  ]);
  // Not among the steps above: nothing may wait for the oracle.
  const lateRates = isolated("late rates", lateRatesStep(now), undefined);
  const [spends, expired] = await money;
  if (expired.length > 0) {
    await isolated("delivery", deliverUntil(now, deliveryDeadline, webhooks, delivery), undefined);
  }
  await lateRates;
  const unreadable = await isolated(
    "held events",
    db.webhookEvent.count({ where: { status: "pending", payload: null } }),
    0
  );
  return {
    watched,
    unreadable,
    covered: synced.synced,
    deferred: page.due - synced.synced,
    transitions: [...synced.transitions, ...expired],
    pending,
    spends: spends.results,
    webhooks,
  };
}
