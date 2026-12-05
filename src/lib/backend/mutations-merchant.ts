import "server-only";

import { randomBytes } from "node:crypto";
import { db } from "@/db";
import { encryptString } from "@/lib/crypto/symmetric";
import type { MerchantSettings } from "@/validators";

function newWebhookSecret(): string {
  return `whsec_${randomBytes(32).toString("base64url")}`;
}

/**
 * Store the settings of a verified signed PUT (`actionId` is that request's evidence row). Creates
 * the merchant on the first save. The webhook secret is created the first time a URL is set and is
 * kept when the URL is cleared, so toggling the webhook never rotates it silently.
 */
export async function saveMerchantSettings(
  pubkey: string,
  settings: MerchantSettings,
  actionId: number
) {
  const data = {
    displayName: settings.displayName,
    payoutAddress: settings.payoutAddress,
    webhookUrl: settings.webhookUrl,
    settingsActionId: actionId,
  };
  const existing = await db.merchant.findUnique({
    where: { pubkey },
    select: { webhookSecretEnc: true },
  });
  const webhookSecretEnc =
    existing?.webhookSecretEnc ?? (settings.webhookUrl ? encryptString(newWebhookSecret()) : null);

  return db.merchant.upsert({
    where: { pubkey },
    create: { pubkey, ...data, webhookSecretEnc },
    update: { ...data, webhookSecretEnc },
    select: { pubkey: true },
  });
}

/** Replace the webhook secret. Returns false when no webhook URL is configured. */
export async function rotateWebhookSecret(pubkey: string): Promise<boolean> {
  const { count } = await db.merchant.updateMany({
    where: { pubkey, webhookUrl: { not: null } },
    data: { webhookSecretEnc: encryptString(newWebhookSecret()) },
  });
  return count > 0;
}
