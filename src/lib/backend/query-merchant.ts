import "server-only";

import { db } from "@/db";
import { decryptString } from "@/lib/crypto/symmetric";
import { SIGNED_ACTION_SELECT, toSignedActionRecord } from "@/lib/backend/signed-action-record";

/**
 * The stored merchant columns plus the signed action that should have produced them. The client
 * verifies the record and compares it with the columns; the encrypted secret never leaves here.
 */
export async function getMerchantSettings(pubkey: string) {
  const row = await db.merchant.findUnique({
    where: { pubkey },
    select: {
      pubkey: true,
      displayName: true,
      payoutAddress: true,
      webhookUrl: true,
      webhookSecretEnc: true,
      suspendedAt: true,
      settingsAction: { select: SIGNED_ACTION_SELECT },
    },
  });
  if (!row) return { merchant: null, action: null };

  const { settingsAction, webhookSecretEnc, ...merchant } = row;
  return {
    merchant: { ...merchant, hasWebhookSecret: webhookSecretEnc != null },
    action: toSignedActionRecord(settingsAction),
  };
}

/** Decrypted webhook secret, or null when none has been created yet. */
export async function getWebhookSecret(pubkey: string): Promise<string | null> {
  const row = await db.merchant.findUnique({
    where: { pubkey },
    select: { webhookSecretEnc: true },
  });
  return row?.webhookSecretEnc ? decryptString(row.webhookSecretEnc) : null;
}
