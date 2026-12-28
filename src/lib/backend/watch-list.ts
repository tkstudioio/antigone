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
/** In-window coins a merchant gets into the renewal page per turn (as `renewPending` starts them). */
const RENEWALS_PER_TURN = 4;
/** An in-window coin with less than this left goes before the others (`RENEW_OVERDUE_MS`). */
const OVERDUE_MS = 12 * 60 * 60 * 1000;
/** How long one selection may take before it is given up, so that it cannot use up the run. */
const SELECT_TIMEOUT_MS = 8_000;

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
/** The same after a public read that failed. */
export const PUBLIC_SYNC_FAILED_MS = 30_000;
/** The same for a payment the tick could not read whole last time: its reads are the costly ones. */
export const PUBLIC_SYNC_TROUBLED_MS = 60_000;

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
 * payments with a contract until their `arbitrateBy` (a late payment still moves `expired → paid`),
 * with a coin (one that did not make it paid, until it settles) or with a coin to bounce (until it
 * is gone); and any payment with extra coins, in the open contract or in the disputed one, whatever
 * its status.
 *
 * Each branch has its own index (prisma/schema.prisma), because settled payments, which nobody
 * watches, are most of the table: keep the conditions as the partial indexes state them.
 */
const watched = (now: Date) => Prisma.sql`(
  status IN ('awaiting_payment', 'paid', 'disputed')
  OR extra_coins IS NOT NULL
  OR disputed_extras IS NOT NULL
  OR (status = 'expired' AND coin_outpoint IS NOT NULL)
  OR (status = 'expired' AND contract_address IS NOT NULL AND arbitrate_by > ${ts(now)})
  OR (status = 'expired' AND coin_due_at IS NOT NULL)
)`;

/** Of those, the ones with a coin: money to follow, not a checkout to wait for. */
const HOLDS_COIN = Prisma.sql`(
  status IN ('paid', 'disputed')
  OR extra_coins IS NOT NULL
  OR disputed_extras IS NOT NULL
  OR (status = 'awaiting_payment' AND coin_outpoint IS NOT NULL)
  OR (status = 'expired' AND coin_outpoint IS NOT NULL)
)`;

/**
 * The kind of a watched payment, or null: an expired one without a coin, looked at recently. A settled
 * payment is due at `claim_at` only for a coin in the open contract: one with nothing but a disputed
 * coin left must not hold a place among the money due until `arbitrate_by`.
 */
const tier = (now: Date) => Prisma.sql`CASE
  WHEN ${HOLDS_COIN} AND (
    last_synced_at IS NULL
    OR coin_due_at <= ${ts(now)}
    OR (claim_at <= ${ts(now)}
      AND (status IN ('awaiting_payment', 'paid', 'expired')
        OR (status <> 'disputed' AND extra_coins IS NOT NULL)))
    OR (arbitrate_by <= ${ts(now)} AND (status = 'disputed' OR disputed_extras IS NOT NULL))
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

/** A selection under {@link SELECT_TIMEOUT_MS}, enforced by the database. */
async function select<T>(query: Prisma.Sql): Promise<T[]> {
  const [, rows] = await db.$transaction([
    db.$executeRaw`SELECT set_config('statement_timeout', ${String(SELECT_TIMEOUT_MS)}, true)`,
    db.$queryRaw<T[]>(query),
  ]);
  return rows;
}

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
  const rows = await select<WatchItem & { due: number }>(Prisma.sql`
    WITH kinds AS (
      SELECT id, merchant_pubkey, COALESCE(watched_at, expires_at) AS since,
        read_failures > 0 AS troubled, ${tier(now)} AS tier
      FROM payment WHERE ${watched(now)}
    ), turns AS (
      SELECT id, tier, since, troubled,
        row_number() OVER (PARTITION BY tier ORDER BY since, id) AS waited,
        row_number() OVER (PARTITION BY tier, merchant_pubkey ORDER BY since, id) AS turn
      FROM kinds WHERE tier IS NOT NULL
    ), fair AS (
      SELECT id, tier, since, troubled,
        LEAST(waited, row_number() OVER (PARTITION BY tier ORDER BY turn, since, id)) AS place
      FROM turns
    ), placed AS (
      SELECT id, tier, troubled,
        row_number() OVER (PARTITION BY tier ORDER BY place, since, id) - 1 AS n,
        count(*) OVER ()::int AS due
      FROM fair
    )
    SELECT id, tier, troubled, due FROM placed
    ORDER BY
      n / CASE tier WHEN 'due' THEN ${SHARE.due}::int WHEN 'money' THEN ${SHARE.money}::int
        WHEN 'waiting' THEN ${SHARE.waiting}::int ELSE ${SHARE.tail}::int END,
      array_position(ARRAY['due', 'money', 'waiting', 'tail'], tier),
      n
    LIMIT ${limit}`);
  return {
    items: rows.map(({ id, tier, troubled }) => ({ id, tier, troubled })),
    due: rows[0]?.due ?? 0,
  };
}

/**
 * The payments a renewal run syncs, in order. First every payment with a coin whose renewal window
 * is open, wherever the tick's queue is: by what the last sync recorded (`coin_due_at`), by the
 * expiry of the payment's own coin, or unknown because no sync ever read it. Those about to expire
 * come first; within each half merchants take turns, {@link RENEWALS_PER_TURN} coins at a time, the
 * nearest expiry first: when there are more than the page takes, no number of coins of some
 * merchants keeps another's out.
 *
 * Then a bounded number of payments whose money no sync has read for {@link STALE_MONEY_MS}: the
 * oldest first, those hard to read after the others and in a random order, so that ones that can
 * never be read do not hold the places. This part is an extra: an error leaves it out.
 */
export async function renewalPage(
  now: Date,
  limits: { due?: number; backstop?: number } = {}
): Promise<WatchPage> {
  const windowMs = gatewayTiming().renewalWindowSec * 1000;
  const opens = Prisma.sql`COALESCE(coin_due_at,
    vtxo_expires_at - make_interval(secs => ${windowMs / 1000}))`;
  type Row = { id: string; troubled: boolean; due: number };
  const due = await select<Row>(Prisma.sql`
    WITH coins AS (
      SELECT id, merchant_pubkey, read_failures > 0 AS troubled, ${opens} AS opens,
        COALESCE(${opens} <= ${before(now, Math.max(0, windowMs - OVERDUE_MS))}, true) AS overdue
      FROM payment
      WHERE ${HOLDS_COIN} AND (
        coin_due_at <= ${ts(now)}
        OR (coin_outpoint IS NOT NULL AND vtxo_expires_at > ${ts(now)}
          AND vtxo_expires_at <= ${before(now, -windowMs)})
        OR (coin_outpoint IS NOT NULL AND vtxo_expires_at IS NULL AND last_synced_at IS NULL)
      )
    ), turns AS (
      SELECT *, (row_number() OVER (
        PARTITION BY overdue, merchant_pubkey ORDER BY opens NULLS FIRST, id
      ) - 1) / ${RENEWALS_PER_TURN}::int AS turn
      FROM coins
    )
    SELECT id, troubled, count(*) OVER ()::int AS due FROM turns
    ORDER BY overdue DESC, turn, opens NULLS FIRST, id
    LIMIT ${limits.due ?? RENEWAL_PAGE}`);
  const stale = await select<Row>(Prisma.sql`
    SELECT id, read_failures > 0 AS troubled, count(*) OVER ()::int AS due FROM payment
    WHERE ${HOLDS_COIN}
      AND (last_synced_at IS NULL OR last_synced_at <= ${before(now, STALE_MONEY_MS)})
      AND NOT (id = ANY(${due.map((row) => row.id)}))
    ORDER BY read_failures > 0, CASE WHEN read_failures > 0 THEN random() END,
      last_synced_at NULLS FIRST, id
    LIMIT ${limits.backstop ?? RENEWAL_BACKSTOP}`).catch((error) => {
    console.error("[renew] cannot select the money not read for too long", error);
    return [];
  });
  return {
    items: [
      ...due.map(({ id, troubled }): WatchItem => ({ id, tier: "due", troubled })),
      ...stale.map(({ id, troubled }): WatchItem => ({ id, tier: "money", troubled })),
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
 * Count the reads of a tick: one more in a row for the payments not read whole, which are returned
 * with their count, and none any more for those read whole. When nothing answered at all, the
 * indexer is what failed: nothing is counted.
 */
export async function recordReads(reads: {
  whole: string[];
  troubled: string[];
  answered: boolean;
}): Promise<{ id: string; failures: number }[]> {
  if (reads.whole.length > 0) {
    await db.$executeRaw`
      UPDATE payment SET read_failures = 0 WHERE id = ANY(${reads.whole}) AND read_failures > 0`;
  }
  if (!reads.answered || reads.troubled.length === 0) return [];
  return db.$queryRaw<{ id: string; failures: number }[]>`
    UPDATE payment SET read_failures = read_failures + 1 WHERE id = ANY(${reads.troubled})
    RETURNING id, read_failures AS failures`;
}

/** How long after the last public read another may start: longer when that one failed. */
const PUBLIC_INTERVAL = Prisma.sql`make_interval(secs => (CASE
  WHEN read_failures > 0 THEN ${PUBLIC_SYNC_TROUBLED_MS}::int
  WHEN sync_claimed_at > COALESCE(last_synced_at, '-infinity') THEN ${PUBLIC_SYNC_FAILED_MS}::int
  ELSE ${PUBLIC_SYNC_INTERVAL_MS}::int
END) / 1000.0)`;

/**
 * Whether a public sync of this payment may read the indexer now. At most one caller per interval
 * gets a yes, across every server instance: {@link PUBLIC_SYNC_INTERVAL_MS}, or longer when the last
 * read failed or the payment is hard to read. None while any other sync read the payment in the
 * last {@link PUBLIC_SYNC_INTERVAL_MS}.
 */
export async function claimPublicSync(id: string, now: Date): Promise<boolean> {
  const count = await db.$executeRaw`
    UPDATE payment SET sync_claimed_at = ${ts(now)}
    WHERE id = ${id}
      AND (sync_claimed_at IS NULL OR sync_claimed_at + ${PUBLIC_INTERVAL} <= ${ts(now)})
      AND (last_synced_at IS NULL
        OR last_synced_at <= ${before(now, PUBLIC_SYNC_INTERVAL_MS)})`;
  return count === 1;
}

/**
 * How long until {@link claimPublicSync} can say yes again, in ms. A read started less than
 * `inFlightMs` ago may still be under way: its answer is a moment away, not a failure's back-off.
 */
export async function publicSyncWait(id: string, now: Date, inFlightMs = 0): Promise<number> {
  const [row] = await db.$queryRaw<{ wait: number; in_flight: boolean }[]>`
    SELECT
      (extract(epoch FROM GREATEST(
        sync_claimed_at + ${PUBLIC_INTERVAL},
        last_synced_at + make_interval(secs => ${PUBLIC_SYNC_INTERVAL_MS / 1000})
      ) - ${ts(now)}) * 1000)::int AS wait,
      COALESCE(sync_claimed_at > COALESCE(last_synced_at, '-infinity')
        AND sync_claimed_at > ${before(now, inFlightMs)}, false) AS in_flight
    FROM payment WHERE id = ${id}`;
  const wait = Math.max(1, row?.wait ?? PUBLIC_SYNC_INTERVAL_MS);
  return row?.in_flight ? Math.min(wait, PUBLIC_SYNC_INTERVAL_MS) : wait;
}

/** What a sync judged a payment's coins by: its bookkeeping writes are compare-and-set on all of it. */
export type SeenCoins = {
  status: string;
  coinOutpoint: string | null;
  extraCoins: string | null;
  disputedExtras: string | null;
};

const unchanged = (seen: SeenCoins) => Prisma.sql`(
  status = ${seen.status}::payment_status
  AND coin_outpoint IS NOT DISTINCT FROM ${seen.coinOutpoint}::text
  AND extra_coins IS NOT DISTINCT FROM ${seen.extraCoins}::text
  AND disputed_extras IS NOT DISTINCT FROM ${seen.disputedExtras}::text
)`;

/** Record the payment's other disputed coins (`disputed_extras`); false when another run was first. */
export async function setDisputedExtras(
  id: string,
  seen: SeenCoins,
  disputedExtras: string | null
): Promise<boolean> {
  const count = await db.$executeRaw`
    UPDATE payment SET disputed_extras = ${disputedExtras}::text
    WHERE id = ${id} AND ${unchanged(seen)}`;
  return count === 1;
}

/**
 * Record when a job must next act on one of the payment's coins (`coin_due_at`). A compare-and-set
 * on everything the caller judged the coins by; false when another run changed it meanwhile.
 */
export async function setCoinDue(
  id: string,
  seen: SeenCoins,
  dueAt: Date | null
): Promise<boolean> {
  const count = await db.$executeRaw`
    UPDATE payment SET coin_due_at = ${dueAt ? ts(dueAt) : Prisma.sql`NULL`}
    WHERE id = ${id} AND ${unchanged(seen)}`;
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
