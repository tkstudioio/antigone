import "server-only";

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * What is stored of a key (encrypted, `src/db/sealed-columns.ts`). It commits to the merchant: a row made to
 * name another one does not match the secret any more.
 */
export const apiKeyHash = (merchantPubkey: string, secret: string) =>
  createHash("sha256")
    .update(JSON.stringify(["antigone-pay:api-key:v2", merchantPubkey, secret]))
    .digest("hex");

/** Stored in place of a revoked key's hash: no secret matches it. */
export const REVOKED_HASH = "revoked";

/** `sk_` + 32 random bytes (base64url). `prefix` is the lookup handle, `hash` the only stored part. */
export function generateApiKey(merchantPubkey: string): {
  secret: string;
  prefix: string;
  hash: string;
} {
  const secret = `sk_${randomBytes(32).toString("base64url")}`;
  return { secret, prefix: secret.slice(0, 12), hash: apiKeyHash(merchantPubkey, secret) };
}

/**
 * Authenticate `Authorization: Bearer sk_…`. Null for a missing/malformed header, unknown prefix,
 * wrong secret, revoked key, or a row that was changed. A key of a suspended merchant authenticates with `suspended: true`
 * (the caller answers 403) and does not touch `lastUsedAt`.
 */
export async function authenticateApiKey(
  authorization: string | null
): Promise<{ merchantPubkey: string; suspended: boolean } | null> {
  const match = /^Bearer (sk_\S+)$/.exec(authorization ?? "");
  if (!match) return null;
  const secret = match[1];

  // Lazy so the pure helpers above are usable (and unit-testable) without a database.
  const { db, lenientDb } = await import("@/db");
  const key = await lenientDb.apiKey.findUnique({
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
  const actual = Buffer.from(apiKeyHash(key.merchantPubkey, secret), "hex");
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;

  if (key.account.merchant?.suspendedAt) {
    return { merchantPubkey: key.merchantPubkey, suspended: true };
  }
  await db.apiKey.update({ where: { id: key.id }, data: { lastUsedAt: new Date() } });
  return { merchantPubkey: key.merchantPubkey, suspended: false };
}
