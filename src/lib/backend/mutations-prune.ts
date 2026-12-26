import "server-only";

import { db } from "@/db";
import { config } from "@/lib/config";

// Bounded deletes of the rows that only ever pile up (docs/data.md): each call removes at most
// `limit` rows, the prune job repeats them within its budget.

/** Ended request budgets (`rate_limit`). */
export function pruneRateLimits(now: Date, limit: number): Promise<number> {
  return db.$executeRaw`
    DELETE FROM "rate_limit" WHERE "key" IN (
      SELECT "key" FROM "rate_limit"
      WHERE "reset_at" < ${now.toISOString()}::timestamptz AT TIME ZONE 'utc'
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED
    )`;
}

/** Expired login challenges. */
export function pruneExpiredChallenges(now: Date, limit: number): Promise<number> {
  return db.$executeRaw`
    DELETE FROM "challenge" WHERE "nonce" IN (
      SELECT "nonce" FROM "challenge"
      WHERE "expiry" < ${now.toISOString()}::timestamptz AT TIME ZONE 'utc'
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED
    )`;
}

/**
 * The only signed paths whose unreferenced rows are not evidence (all `POST`; POSIX regular
 * expressions on `signed_action.path`). An allowlist: a path added later is kept for ever until
 * someone lists it here. Never listed: the settings `PUT`s (their history proves past payout
 * addresses and fees), release, refund offer, payment creation, verdicts and chat messages.
 */
export const PRUNABLE_SIGNED_PATHS = [
  "^/api/auth/register$",
  "^/api/chat/[^/?]+/read$",
  "^/api/merchant/payments/read$",
  "^/api/merchant/payments/[^/?]+/read$",
  "^/api/merchant/payments/[^/?]+/cancel$",
  "^/api/merchant/api-keys$",
  "^/api/merchant/api-keys/[^/?]+/revoke$",
  "^/api/merchant/webhook-secret$",
  "^/api/admin/merchants/[^/?]+/suspend$",
  // Refused attempts only: the accepted registration and dispute reason are referenced.
  "^/api/pay/[^/?]+/contract$",
  "^/api/pay/[^/?]+/dispute$",
] as const;

/**
 * Unreferenced rows of {@link PRUNABLE_SIGNED_PATHS} older than the retention period (far past the
 * two minutes a signature is accepted, so a pruned request cannot be replayed). The `NOT EXISTS`
 * list must name every foreign key to `signed_action` (a test compares it with the database): the
 * optional ones would otherwise be silently set to null by the delete.
 */
export function pruneSignedActions(now: Date, limit: number): Promise<number> {
  const before = new Date(now.getTime() - config.signedActionRetentionMs).toISOString();
  const pattern = PRUNABLE_SIGNED_PATHS.join("|");
  return db.$executeRaw`
    DELETE FROM "signed_action" WHERE "id" IN (
      SELECT s."id" FROM "signed_action" s
      WHERE s."created_at" < ${before}::timestamptz AT TIME ZONE 'utc'
        AND s."method" = 'POST'
        AND s."path" ~ ${pattern}
        AND NOT EXISTS (SELECT 1 FROM "merchant" m WHERE m."settings_action_id" = s."id")
        AND NOT EXISTS (SELECT 1 FROM "merchant" m WHERE m."webhook_action_id" = s."id")
        AND NOT EXISTS (SELECT 1 FROM "merchant" m WHERE m."default_link_ttl_action_id" = s."id")
        AND NOT EXISTS (SELECT 1 FROM "setting" g WHERE g."fee_address_action_id" = s."id")
        AND NOT EXISTS (SELECT 1 FROM "payment" p WHERE p."fee_action_id" = s."id")
        AND NOT EXISTS (SELECT 1 FROM "payment" p WHERE p."payout_action_id" = s."id")
        AND NOT EXISTS (SELECT 1 FROM "payment" p WHERE p."buyer_action_id" = s."id")
        AND NOT EXISTS (SELECT 1 FROM "payment" p WHERE p."dispute_action_id" = s."id")
        AND NOT EXISTS (SELECT 1 FROM "payment" p WHERE p."verdict_action_id" = s."id")
        AND NOT EXISTS (SELECT 1 FROM "message" c WHERE c."signed_action_id" = s."id")
      ORDER BY s."created_at"
      LIMIT ${limit}
      FOR UPDATE OF s SKIP LOCKED
    )`;
}
