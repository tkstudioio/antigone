import "server-only";

import { db } from "@/db";

/** The merchant's keys, newest first. Never selects `hash`. */
export function listApiKeys(pubkey: string) {
  return db.apiKey.findMany({
    where: { merchantPubkey: pubkey },
    orderBy: { id: "desc" },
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
