import "server-only";

import { db } from "@/db";
import { config } from "@/lib/config";
import { decryptString, webhookSecretContext } from "@/lib/crypto/symmetric";
import { SIGNED_ACTION_SELECT, toSignedActionRecord } from "@/lib/backend/signed-action-record";

/**
 * The stored merchant columns plus the signed actions that should have produced them (settings and
 * webhook, kept apart). The client verifies each record and compares it with the columns; the
 * encrypted secret never leaves here.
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
      defaultLinkTtlMinutes: true,
      defaultSuccessUrl: true,
      defaultCancelUrl: true,
      settingsAction: { select: SIGNED_ACTION_SELECT },
      webhookAction: { select: SIGNED_ACTION_SELECT },
    },
  });
  // The gateway's default link lifetime, shown next to the merchant's own (null) choice.
  const gatewayDefaultLinkTtlMinutes = config.defaultLinkTtlMs / 60_000;
  if (!row) {
    return {
      merchant: null,
      settingsAction: null,
      webhookAction: null,
      gatewayDefaultLinkTtlMinutes,
    };
  }

  const { settingsAction, webhookAction, webhookSecretEnc, ...merchant } = row;
  return {
    merchant: { ...merchant, hasWebhookSecret: webhookSecretEnc != null },
    settingsAction: toSignedActionRecord(settingsAction),
    webhookAction: toSignedActionRecord(webhookAction),
    gatewayDefaultLinkTtlMinutes,
  };
}

/** Decrypted webhook secret, or null when none has been created yet. */
export async function getWebhookSecret(pubkey: string): Promise<string | null> {
  const row = await db.merchant.findUnique({
    where: { pubkey },
    select: { webhookSecretEnc: true },
  });
  return row?.webhookSecretEnc
    ? decryptString(row.webhookSecretEnc, webhookSecretContext(pubkey))
    : null;
}
