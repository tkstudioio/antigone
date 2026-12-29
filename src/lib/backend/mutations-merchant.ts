import "server-only";

import { randomBytes } from "node:crypto";
import { db } from "@/db";
import { ARBITER_NOT_MERCHANT, isArbiterKey } from "@/lib/backend/admin-key";
import { encryptString, webhookSecretContext } from "@/lib/crypto/symmetric";
import type { MerchantCheckoutSettings, MerchantSettings, MerchantWebhook } from "@/validators";

function newWebhookSecret(): string {
  return `whsec_${randomBytes(32).toString("base64url")}`;
}

/** A new URL or secret deserves a fresh start: the delivery pause of the endpoint is cleared. */
const ENDPOINT_HEALTHY = { webhookFailures: 0, webhookPausedUntil: null };

/**
 * Store the settings of a verified signed PUT (`actionId` is that request's evidence row). Creates
 * the merchant on the first save; the webhook columns are untouched (they have their own action).
 * Throws for the arbiter's key: `signedRoute` already refuses it (403), this is the backstop at the
 * only place a merchant row is created.
 */
export async function saveMerchantSettings(
  pubkey: string,
  settings: MerchantSettings,
  actionId: number
) {
  if (isArbiterKey(pubkey)) throw new Error(ARBITER_NOT_MERCHANT);
  const data = {
    displayName: settings.displayName,
    payoutAddress: settings.payoutAddress,
    settingsActionId: actionId,
  };
  return db.merchant.upsert({
    where: { pubkey },
    create: { pubkey, ...data },
    update: data,
    select: { pubkey: true },
  });
}

/**
 * Store the webhook URL of a verified signed PUT (`actionId` is its evidence row). Returns false
 * when the merchant has no settings yet. The secret is created the first time a URL is set and is
 * kept when the URL is cleared, so toggling the webhook never rotates it silently.
 */
export async function saveMerchantWebhook(
  pubkey: string,
  { webhookUrl }: MerchantWebhook,
  actionId: number
): Promise<boolean> {
  const existing = await db.merchant.findUnique({
    where: { pubkey },
    select: { webhookSecretEnc: true },
  });
  if (!existing) return false;
  await db.merchant.update({
    where: { pubkey },
    data: {
      webhookUrl,
      webhookActionId: actionId,
      webhookSecretEnc:
        existing.webhookSecretEnc ??
        (webhookUrl ? encryptString(newWebhookSecret(), webhookSecretContext(pubkey)) : null),
      ...ENDPOINT_HEALTHY,
      // Another endpoint: it has to show again that it answers quickly.
      webhookResponsive: false,
    },
  });
  return true;
}

/** Replace the webhook secret. Returns false when no webhook URL is configured. */
export async function rotateWebhookSecret(pubkey: string): Promise<boolean> {
  const { count } = await db.merchant.updateMany({
    where: { pubkey, webhookUrl: { not: null } },
    data: {
      webhookSecretEnc: encryptString(newWebhookSecret(), webhookSecretContext(pubkey)),
      ...ENDPOINT_HEALTHY,
    },
  });
  return count > 0;
}

/**
 * Store the defaults of new payments (link lifetime, return URLs, currency) of a verified signed PUT
 * (`actionId` is its evidence row). A currency left out is not touched. Returns false when the merchant has no settings yet.
 */
export async function saveCheckoutSettings(
  pubkey: string,
  {
    defaultLinkTtlMinutes,
    defaultSuccessUrl,
    defaultCancelUrl,
    defaultCurrency,
  }: MerchantCheckoutSettings,
  actionId: number
): Promise<boolean> {
  const { count } = await db.merchant.updateMany({
    where: { pubkey },
    data: {
      defaultLinkTtlMinutes,
      defaultSuccessUrl,
      defaultCancelUrl,
      defaultCurrency,
      defaultLinkTtlActionId: actionId,
    },
  });
  return count === 1;
}
