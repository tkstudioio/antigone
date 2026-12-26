import "server-only";

import { db } from "@/db";

/** Keys listed at most: every active one, then the latest revoked. */
export const LISTED_API_KEYS = 100;

/** The merchant's keys, active ones first, each group newest first. Never selects `hash`. */
export function listApiKeys(pubkey: string) {
  return db.apiKey.findMany({
    where: { merchantPubkey: pubkey },
    orderBy: [{ revokedAt: { sort: "desc", nulls: "first" } }, { id: "desc" }],
    take: LISTED_API_KEYS,
    select: {
      id: true,
      name: true,
      prefix: true,
      createdAt: true,
      lastUsedAt: true,
      revokedAt: true,
    },
  });
}
