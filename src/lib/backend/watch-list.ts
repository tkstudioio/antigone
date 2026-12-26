import "server-only";

import { Prisma } from "@prisma/client";
import { db } from "@/db";
import { gatewayTiming } from "@/lib/config";
import type { WatchItem, WatchTier } from "@/lib/sync-order";

// Which payments a periodic run takes (docs/lifecycle.md, "Which payments a run takes"). The
// ordering runs in the database on a few small columns: a run loads only the payments it syncs.
// The bookkeeping columns are written with raw SQL because Prisma would move `updated_at` with
// them, which the admin's dispute list shows as the date of the dispute.

/** Payments one tick takes at most; the others wait for the next runs. */
export const TICK_PAGE = 2_000;
/** In-window coins one renewal run takes at most (it can renew far fewer), nearest first. */
export const RENEWAL_PAGE = 5_000;
/** Payments with money not read for {@link STALE_MONEY_MS} that a renewal run syncs at most. */
export const RENEWAL_BACKSTOP = 1_000;
/** A merchant's in-window coins that go by date alone in the renewal page; its others go last. */
const RENEWALS_LISTED_PER_MERCHANT = 500;

/**
 * How often the tick looks at an expired payment that never received a coin. A coin counts as
 * `paid` with 12 h or more left (`MIN_PAID_LIFETIME_MS`): looking every 6 h finds it with time to
 * renew it, even if one look fails. A buyer who pays late on the open pay page does not wait for
 * this: the page calls the public sync.
 */
export const TAIL_INTERVAL_MS = 6 * 60 * 60 * 1000;
/** For this long after its deadline it is still looked at on every tick: most late coins come soon. */
const RECENT_MS = 2 * 60 * 60 * 1000;
/** Such a payment gets one more look in the last hour before it leaves the watch list. */
const LAST_LOOK_MS = 60 * 60 * 1000;
/**
 * Payments with money are read on every tick (15 minutes). One not read for this long, eight
 * ticks, means the watcher is falling behind or cannot read it: a warning, and the renewal job
 * syncs it too.
 */
export const STALE_MONEY_MS = 2 * 60 * 60 * 1000;
/** The least time between two public syncs of one payment that read the indexer. */
export const PUBLIC_SYNC_INTERVAL_MS = 3_000;

/**
 * How many payments of each kind the page takes in turn, so that none can use up a run: about a
 * quarter of a full page is money due now. A kind with fewer payments leaves its places to the
 * others. The counts are whole chunks (`CHUNK_SIZE`).
 */
const SHARE: Record<WatchTier, number> = { due: 75, money: 50, waiting: 100, tail: 100 };

/** A date as the UTC text of a `timestamp` column, whatever the database session's time zone. */
const ts = (date: Date) => Prisma.sql`${date.toISOString().replace("Z", "")}::timestamp`;
const before = (now: Date, ms: number) => ts(new Date(now.getTime() - ms));

/**
 * The payments whose coins the jobs follow: `awaiting_payment`, `paid`, `disputed`; `expired`
 * payments with a contract until their `arbitrateBy` (a late payment still moves `expired → paid`)
 * or with a coin (one that did not make it paid, until it settles); and any payment with extra
 * coins, whatever its status.
 */
const watched = (now: Date) => Prisma.sql`(
  status IN ('awaiting_payment', 'paid', 'disputed')
  OR extra_coins IS NOT NULL
  OR (status = 'expired' AND (
    coin_outpoint IS NOT NULL OR (contract_address IS NOT NULL AND arbitrate_by > ${ts(now)})
  ))
)`;

/** Of those, the ones with a coin: money to follow, not a checkout to wait for. */
const HOLDS_COIN = Prisma.sql`(
  status IN ('paid', 'disputed')
  OR extra_coins IS NOT NULL
  OR (status IN ('awaiting_payment', 'expired') AND coin_outpoint IS NOT NULL)
)`;

/** The kind of a watched payment, or null: an expired one without a coin, looked at recently. */
const tier = (now: Date) => Prisma.sql`CASE
  WHEN ${HOLDS_COIN} AND (
    last_synced_at IS NULL
    OR coin_due_at <= ${ts(now)}
    OR (status <> 'disputed' AND claim_at <= ${ts(now)})
    OR (status = 'disputed' AND arbitrate_by <= ${ts(now)})
  ) THEN 'due'
  WHEN ${HOLDS_COIN} THEN 'money'
  WHEN status = 'awaiting_payment' OR coin_due_at IS NOT NULL THEN 'waiting'
  WHEN last_synced_at IS NULL OR last_synced_at <= ${before(now, TAIL_INTERVAL_MS)}
    OR watched_at IS NULL OR watched_at <= ${before(now, TAIL_INTERVAL_MS)}
    OR expires_at > ${before(now, RECENT_MS)}
    OR (arbitrate_by <= ${before(now, -LAST_LOOK_MS)}
      AND last_synced_at <= arbitrate_by - make_interval(secs => ${LAST_LOOK_MS / 1000}))
  THEN 'tail'
END`;

export type WatchPage = {
  /** The payments to sync, in order. */
  items: WatchItem[];
  /** Every payment due for a look now, those beyond the page included. */
  due: number;
};

/**
 * The payments one tick syncs, in order: at most `limit`, the kinds taking turns ({@link SHARE},
 * `due` first). Within a kind a payment's place is the better of two: how long it has waited for
 * the tick among all of them, which nothing can hold back for ever; and the same after giving every
 * merchant one place at a time, so that one merchant's backlog does not hold back the others.
 * A payment the tick never took has waited since its pay deadline, not since for ever: new
 * checkouts queue behind the old ones.
 */
export async function watchPage(now: Date, limit = TICK_PAGE): Promise<WatchPage> {
  const rows = await db.$queryRaw<{ id: string; tier: WatchTier; due: number }[]>`
    WITH kinds AS (
      SELECT id, merchant_pubkey, COALESCE(watched_at, expires_at) AS since, ${tier(now)} AS tier
      FROM payment WHERE ${watched(now)}
    ), turns AS (
      SELECT id, tier, since,
        row_number() OVER (PARTITION BY tier ORDER BY since, id) AS waited,
        row_number() OVER (PARTITION BY tier, merchant_pubkey ORDER BY since, id) AS turn
      FROM kinds WHERE tier IS NOT NULL
    ), fair AS (
      SELECT id, tier, since,
        LEAST(waited, row_number() OVER (PARTITION BY tier ORDER BY turn, since, id)) AS place
      FROM turns
    ), placed AS (
      SELECT id, tier, row_number() OVER (PARTITION BY tier ORDER BY place, since, id) - 1 AS n,
        count(*) OVER ()::int AS due
      FROM fair
    )
    SELECT id, tier, due FROM placed
    ORDER BY
      n / CASE tier WHEN 'due' THEN ${SHARE.due}::int WHEN 'money' THEN ${SHARE.money}::int
        WHEN 'waiting' THEN ${SHARE.waiting}::int ELSE ${SHARE.tail}::int END,
      array_position(ARRAY['due', 'money', 'waiting', 'tail'], tier),
      n
    LIMIT ${limit}`;
  return {
    items: rows.map(({ id, tier }) => ({ id, tier })),
    due: rows[0]?.due ?? 0,
  };
}

/**
 * The payments a renewal run syncs, in order. First every payment with a coin whose renewal window
 * is open, wherever the tick's queue is: by what the last sync recorded (`coin_due_at`), by the
 * expiry of the payment's own coin, or unknown because no sync ever read it. The nearest to its
 * window's opening comes first, a merchant's beyond {@link RENEWALS_LISTED_PER_MERCHANT} after
 * everyone else's. Then the money no sync has read for {@link STALE_MONEY_MS}, the oldest first.
 */
export async function renewalPage(
  now: Date,
  limits: { due?: number; backstop?: number } = {}
): Promise<WatchPage> {
  const opens = Prisma.sql`COALESCE(coin_due_at,
    vtxo_expires_at - make_interval(secs => ${gatewayTiming().renewalWindowSec}))`;
  const due = await db.$queryRaw<{ id: string; due: number }[]>`
    WITH coins AS (
      SELECT id, ${opens} AS opens,
        row_number() OVER (PARTITION BY merchant_pubkey ORDER BY ${opens} NULLS FIRST, id) AS turn
      FROM payment
      WHERE ${HOLDS_COIN} AND (
        coin_due_at <= ${ts(now)}
        OR (vtxo_expires_at > ${ts(now)}
          AND vtxo_expires_at <= ${before(now, -gatewayTiming().renewalWindowSec * 1000)})
        OR (last_synced_at IS NULL AND vtxo_expires_at IS NULL)
      )
    )
    SELECT id, count(*) OVER ()::int AS due FROM coins
    ORDER BY turn > ${RENEWALS_LISTED_PER_MERCHANT}, opens NULLS FIRST, id
    LIMIT ${limits.due ?? RENEWAL_PAGE}`;
  const stale = await db.$queryRaw<{ id: string; due: number }[]>`
    SELECT id, count(*) OVER ()::int AS due FROM payment
    WHERE ${HOLDS_COIN}
      AND (last_synced_at IS NULL OR last_synced_at <= ${before(now, STALE_MONEY_MS)})
      AND NOT (id = ANY(${due.map((row) => row.id)}))
    ORDER BY last_synced_at NULLS FIRST, id
    LIMIT ${limits.backstop ?? RENEWAL_BACKSTOP}`;
  return {
    items: [
      ...due.map(({ id }): WatchItem => ({ id, tier: "due" })),
      ...stale.map(({ id }): WatchItem => ({ id, tier: "money" })),
    ],
    due: (due[0]?.due ?? 0) + (stale[0]?.due ?? 0),
  };
}

/** Give the payments' turn in the tick's queue away: they are being synced now. */
export async function takeTurn(ids: string[], now: Date): Promise<void> {
  await db.$executeRaw`UPDATE payment SET watched_at = ${ts(now)} WHERE id = ANY(${ids})`;
}

/** Record that a sync which started at `now` read these payments' coins. Never moves back. */
export async function stampSynced(ids: string[], now: Date): Promise<void> {
  if (ids.length === 0) return;
  await db.$executeRaw`
    UPDATE payment SET last_synced_at = GREATEST(last_synced_at, ${ts(now)})
    WHERE id = ANY(${ids})`;
}

/**
 * Whether a public sync of this payment may read the indexer now. At most one caller per
 * {@link PUBLIC_SYNC_INTERVAL_MS} gets a yes, across every server instance, whether or not its read
 * then succeeds, and none while any other sync read the payment that recently.
 */
export async function claimPublicSync(id: string, now: Date): Promise<boolean> {
  const free = before(now, PUBLIC_SYNC_INTERVAL_MS);
  const count = await db.$executeRaw`
    UPDATE payment SET sync_claimed_at = ${ts(now)}
    WHERE id = ${id}
      AND (sync_claimed_at IS NULL OR sync_claimed_at <= ${free})
      AND (last_synced_at IS NULL OR last_synced_at <= ${free})`;
  return count === 1;
}

/**
 * Record when a job must next act on one of the payment's coins (`coin_due_at`). A compare-and-set
 * on everything the caller judged the coins by; false when another run changed it meanwhile.
 */
export async function setCoinDue(
  id: string,
  seen: { status: string; coinOutpoint: string | null; extraCoins: string | null },
  dueAt: Date | null
): Promise<boolean> {
  const count = await db.$executeRaw`
    UPDATE payment SET coin_due_at = ${dueAt ? ts(dueAt) : Prisma.sql`NULL`}
    WHERE id = ${id}
      AND status = ${seen.status}::payment_status
      AND coin_outpoint IS NOT DISTINCT FROM ${seen.coinOutpoint}::text
      AND extra_coins IS NOT DISTINCT FROM ${seen.extraCoins}::text`;
  return count === 1;
}

/**
 * The size of the watch list, after a warning in the log when some payment with money has not been
 * read for {@link STALE_MONEY_MS}.
 */
export async function reviewWatchList(now: Date, job: string): Promise<number> {
  const stale = before(now, STALE_MONEY_MS);
  const read = Prisma.sql`COALESCE(last_synced_at, expires_at)`;
  const [row] = await db.$queryRaw<{ watched: number; stale: number; minutes: number | null }[]>`
    SELECT count(*)::int AS watched,
      (count(*) FILTER (WHERE ${HOLDS_COIN} AND ${read} <= ${stale}))::int AS stale,
      (extract(epoch FROM ${ts(now)} - min(${read}) FILTER (WHERE ${HOLDS_COIN})) / 60)::int
        AS minutes
    FROM payment WHERE ${watched(now)}`;
  if (row.stale > 0) {
    console.warn(
      `[${job}] ${row.stale} payments with money not read for over ` +
        `${STALE_MONEY_MS / 60_000} minutes, the oldest for ${row.minutes}`
    );
  }
  return row.watched;
}
