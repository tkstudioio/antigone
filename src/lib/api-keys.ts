import "server-only";

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

const sha256Hex = (value: string) => createHash("sha256").update(value).digest("hex");

/** `sk_` + 32 random bytes (base64url). `prefix` is the lookup handle, `hash` the only stored part. */
export function generateApiKey(): { secret: string; prefix: string; hash: string } {
  const secret = `sk_${randomBytes(32).toString("base64url")}`;
  return { secret, prefix: secret.slice(0, 12), hash: sha256Hex(secret) };
}

/**
 * Authenticate `Authorization: Bearer sk_…`. Null for a missing/malformed header, unknown prefix,
 * wrong secret or revoked key. A key of a suspended merchant authenticates with `suspended: true`
 * (the caller answers 403) and does not touch `lastUsedAt`.
 */
export async function authenticateApiKey(
  authorization: string | null
): Promise<{ merchantPubkey: string; suspended: boolean } | null> {
  const match = /^Bearer (sk_\S+)$/.exec(authorization ?? "");
  if (!match) return null;
  const secret = match[1];

  // Lazy so the pure helpers above are usable (and unit-testable) without a database.
  const { db } = await import("@/db");
  const key = await db.apiKey.findUnique({
    where: { prefix: secret.slice(0, 12) },
    select: {
      id: true,
      hash: true,
      merchantPubkey: true,
      revokedAt: true,
      account: { select: { merchant: { select: { suspendedAt: true } } } },
    },
  });
  if (!key || key.revokedAt) return null;

  const expected = Buffer.from(key.hash, "hex");
  const actual = Buffer.from(sha256Hex(secret), "hex");
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;

  if (key.account.merchant?.suspendedAt) {
    return { merchantPubkey: key.merchantPubkey, suspended: true };
  }
  await db.apiKey.update({ where: { id: key.id }, data: { lastUsedAt: new Date() } });
  return { merchantPubkey: key.merchantPubkey, suspended: false };
}
