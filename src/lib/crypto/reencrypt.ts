// No `server-only` import: run by `scripts/reencrypt-secrets.ts` through tsx.
import { createHash } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { decryptString, encryptString, storedFormat, webhookSecretContext } from "./symmetric";

export type ReencryptReport = {
  /** Stored webhook secrets. */
  total: number;
  /** Already in the current format, with the current key. */
  current: number;
  /** Rewritten (or, in a dry run, that would be). */
  reencrypted: number;
  /** Changed by somebody else meanwhile (e.g. rotated): run again. */
  changed: number;
  /** Merchants whose secret no key of the keyring opens in their row. */
  unreadable: string[];
  /**
   * Merchants with a legacy (v1) secret that another merchant has too: v1 was not bound to its row,
   * so one may have been copied. Left alone: rotate those secrets.
   */
  duplicated: string[];
};

/**
 * Rewrites every stored webhook secret with the current `AT_REST_KEY` and the current format. Each
 * write is a compare-and-set on the value read, so a rotation in between is never undone, and
 * running it again is a no-op. Never logs or returns a secret.
 */
export async function reencryptWebhookSecrets(
  db: PrismaClient,
  { apply }: { apply: boolean }
): Promise<ReencryptReport> {
  const rows = await db.merchant.findMany({
    where: { webhookSecretEnc: { not: null } },
    select: { pubkey: true, webhookSecretEnc: true },
    orderBy: { pubkey: "asc" },
  });
  const report: ReencryptReport = {
    total: rows.length,
    current: 0,
    reencrypted: 0,
    changed: 0,
    unreadable: [],
    duplicated: [],
  };

  const readable: { pubkey: string; stored: string; secret: string; digest: string }[] = [];
  const owners = new Map<string, number>();
  for (const { pubkey, webhookSecretEnc } of rows) {
    const stored = webhookSecretEnc!;
    try {
      const secret = decryptString(stored, webhookSecretContext(pubkey), { allowV1: true });
      const digest = createHash("sha256").update(secret).digest("hex");
      readable.push({ pubkey, stored, secret, digest });
      owners.set(digest, (owners.get(digest) ?? 0) + 1);
    } catch {
      report.unreadable.push(pubkey);
    }
  }

  for (const { pubkey, stored, secret, digest } of readable) {
    const format = storedFormat(stored);
    if (format === "current") {
      report.current++;
    } else if (format === "v1" && owners.get(digest)! > 1) {
      report.duplicated.push(pubkey);
    } else if (!apply) {
      report.reencrypted++;
    } else {
      const { count } = await db.merchant.updateMany({
        where: { pubkey, webhookSecretEnc: stored },
        data: { webhookSecretEnc: encryptString(secret, webhookSecretContext(pubkey)) },
      });
      if (count === 1) report.reencrypted++;
      else report.changed++;
    }
  }
  return report;
}
