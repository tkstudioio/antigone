import { createHash } from "node:crypto";
import { within } from "@/lib/within";

export { clientIp } from "@/lib/auth/client-ip";

// Fixed-window request budgets in two layers (docs/ddos.md):
//  1. a Map in this instance: free, so a flood is refused without touching anything;
//  2. a `rate_limit` row shared by every instance, one atomic upsert per check.
//
// Every bucket FAILS OPEN to layer 1 when the shared row cannot be read or written. Every limited
// route needs the same database to do anything costly, so failing closed would protect nothing and
// would turn a database hiccup into an outage of login, registration and checkout.

type Bucket = {
  count: number;
  resetAt: number;
};

const globalForRateLimit = globalThis as unknown as {
  rateLimitBuckets?: Map<string, Bucket>;
};

const buckets = globalForRateLimit.rateLimitBuckets ?? new Map<string, Bucket>();

if (process.env.NODE_ENV !== "production") {
  globalForRateLimit.rateLimitBuckets = buckets;
}

/** Buckets held in memory at most: beyond it the oldest are forgotten. */
export const MAX_LOCAL_BUCKETS = 10_000;
/** How long a request waits for the shared counter before going on without it. */
const SHARED_TIMEOUT_MS = 1_000;
const WARN_EVERY_MS = 60_000;

let warnedAt = 0;

function makeRoom(now: number) {
  if (buckets.size < MAX_LOCAL_BUCKETS) return;
  for (const [key, bucket] of buckets) {
    if (bucket.resetAt <= now) buckets.delete(key);
  }
  // Still full of live buckets: drop the oldest tenth, so this walk does not run on every request.
  if (buckets.size < MAX_LOCAL_BUCKETS) return;
  let excess = MAX_LOCAL_BUCKETS / 10;
  for (const key of buckets.keys()) {
    if (excess-- <= 0) break;
    buckets.delete(key);
  }
}

/**
 * This instance's budget only, nothing stored: for work that costs no database at all. Everything
 * else takes {@link consumeRateLimit}.
 */
export function localRateLimit(key: string, limit: number, windowMs: number): boolean {
  const now = Date.now();
  const bucket = buckets.get(key);

  if (!bucket || bucket.resetAt <= now) {
    buckets.delete(key);
    makeRoom(now);
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }

  if (bucket.count >= limit) {
    return false;
  }

  bucket.count += 1;
  return true;
}

/** Counts one request in the shared row; its count and the time left in its window. */
async function countShared(key: string, limit: number, windowMs: number) {
  const { db } = await import("@/db");
  // The key holds a client address: only its hash is stored.
  const hashed = createHash("sha256").update(key).digest("hex");
  const rows = await db.$queryRaw<{ count: number; remaining_ms: number }[]>`
    INSERT INTO "rate_limit" AS r ("key", "count", "reset_at")
    VALUES (
      ${hashed}, 1,
      (now() AT TIME ZONE 'utc') + ${windowMs}::double precision * interval '1 millisecond'
    )
    ON CONFLICT ("key") DO UPDATE SET
      "count" = CASE WHEN r."reset_at" <= (now() AT TIME ZONE 'utc') THEN 1
                     ELSE LEAST(r."count" + 1, ${limit + 1}::int) END,
      "reset_at" = CASE WHEN r."reset_at" <= (now() AT TIME ZONE 'utc') THEN EXCLUDED."reset_at"
                        ELSE r."reset_at" END
    RETURNING
      "count",
      (EXTRACT(EPOCH FROM ("reset_at" - (now() AT TIME ZONE 'utc'))) * 1000)::double precision
        AS "remaining_ms"`;
  return rows[0];
}

function warn(reason: unknown) {
  if (Date.now() - warnedAt < WARN_EVERY_MS) return;
  warnedAt = Date.now();
  console.warn("[rate-limit] shared counter unavailable, limiting per instance only", reason);
}

/**
 * Takes one request out of `key`'s budget of `limit` per `windowMs`; false when it is spent, on
 * this instance or across all of them. Always `await` it: a pending promise is truthy.
 */
export async function consumeRateLimit(
  key: string,
  limit: number,
  windowMs: number
): Promise<boolean> {
  if (!localRateLimit(key, limit, windowMs)) return false;

  let shared: Awaited<ReturnType<typeof countShared>> | null = null;
  try {
    shared = await within(countShared(key, limit, windowMs), SHARED_TIMEOUT_MS, () => {
      warn("timed out");
      return null;
    });
  } catch (error) {
    warn(error);
  }
  if (!shared || shared.count <= limit) return true;

  // Remember the refusal here, so what follows costs no query until the window ends.
  buckets.set(key, { count: limit, resetAt: Date.now() + shared.remaining_ms });
  return false;
}
