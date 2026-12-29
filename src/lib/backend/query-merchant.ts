import "server-only";

import { db, lenientDb } from "@/db";
import { config } from "@/lib/config";
import { UNREADABLE, decryptString, webhookSecretContext } from "@/lib/crypto/symmetric";
import {
  SIGNED_ACTION_SELECT,
  actionOf,
  toSignedActionRecord,
} from "@/lib/backend/signed-action-record";
import { MERCHANT_SETTINGS_PATH, MERCHANT_WEBHOOK_PATH } from "@/lib/merchant/settings";

/**
 * The stored merchant columns plus the signed actions that should have produced them (settings and
 * webhook, kept apart). The client verifies each record and compares it with the columns; the
 * encrypted secret never leaves here. A column that does not open does not fail the page: the name and the
 * URL then differ from the signed ones, which is what the client shows and offers to save again.
 */
export async function getMerchantSettings(pubkey: string) {
  const row = await lenientDb.merchant.findUnique({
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
      defaultCurrency: true,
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
    merchant: {
      ...merchant,
      defaultSuccessUrl: readable(merchant.defaultSuccessUrl),
      defaultCancelUrl: readable(merchant.defaultCancelUrl),
      hasWebhookSecret: webhookSecretEnc != null,
    },
    settingsAction: actionOf(toSignedActionRecord(settingsAction), {
      pubkey,
      method: "PUT",
      path: MERCHANT_SETTINGS_PATH,
    }),
    webhookAction: actionOf(toSignedActionRecord(webhookAction), {
      pubkey,
      method: "PUT",
      path: MERCHANT_WEBHOOK_PATH,
    }),
    gatewayDefaultLinkTtlMinutes,
  };
}

const readable = (value: string | null) => (value === UNREADABLE ? null : value);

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
