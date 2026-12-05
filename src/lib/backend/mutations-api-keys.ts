import "server-only";

import { db } from "@/db";
import { generateApiKey } from "@/lib/api-keys";
import { MAX_ACTIVE_API_KEYS } from "@/validators";

/** Create a key. Returns the secret exactly once (null when the active-key limit is reached). */
export async function createApiKey(pubkey: string, name: string) {
  const active = await db.apiKey.count({ where: { merchantPubkey: pubkey, revokedAt: null } });
  if (active >= MAX_ACTIVE_API_KEYS) return null;

  const { secret, prefix, hash } = generateApiKey();
  const row = await db.apiKey.create({
    data: { merchantPubkey: pubkey, name, prefix, hash },
    select: { id: true, name: true, prefix: true, createdAt: true },
  });
  return { ...row, secret };
}

/** Revoke a key of this merchant. False when it does not exist or belongs to someone else. */
export async function revokeApiKey(pubkey: string, id: number): Promise<boolean> {
  const key = await db.apiKey.findFirst({
    where: { id, merchantPubkey: pubkey },
    select: { id: true },
  });
  if (!key) return false;
  // Idempotent: a second revoke keeps the first `revokedAt`.
  await db.apiKey.updateMany({
    where: { id, merchantPubkey: pubkey, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  return true;
}
