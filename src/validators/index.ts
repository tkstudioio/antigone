import { z } from "zod";
import { isArkadeAddress } from "@/lib/ark/address";

export const MIN_PASSPHRASE_LENGTH = 8;

/** Passphrase field shared by the create/restore account forms. */
export const passphraseSchema = z
  .string()
  .min(
    MIN_PASSPHRASE_LENGTH,
    `The passphrase must be at least ${MIN_PASSPHRASE_LENGTH} characters`
  );

export const loginSchema = z.object({
  pubkey: z.string().min(1),
  nonce: z.string().min(1),
  signature: z.string().min(1),
});

export const challengeSchema = z.object({
  pubkey: z.string().min(1),
});

export const registerSchema = z.object({
  pubkey: z.string().min(1),
  username: z.string().min(2),
});

/** `https:` only, except `http:` for local development targets. */
function isAllowedWebhookUrl(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.protocol === "https:") return true;
    return (
      url.protocol === "http:" && (url.hostname === "localhost" || url.hostname === "127.0.0.1")
    );
  } catch {
    return false;
  }
}

export const arkadeAddressSchema = z
  .string()
  .refine((value) => isArkadeAddress(value), "Enter a valid Arkade address for this network");

/** Body of the signed `PUT /api/merchant/settings`: the whole settings state, every time. */
export const merchantSettingsSchema = z.object({
  displayName: z.string().trim().min(1, "Enter a display name").max(64, "At most 64 characters"),
  payoutAddress: arkadeAddressSchema,
  webhookUrl: z
    .string()
    .max(2048)
    .refine(isAllowedWebhookUrl, "Use an https URL (http is only allowed for localhost)")
    .nullable(),
});

export type MerchantSettings = z.infer<typeof merchantSettingsSchema>;

/** Body of the signed `POST /api/merchant/webhook-secret` (rotate): nothing but the signature. */
export const rotateWebhookSecretSchema = z.object({});

export const MAX_ACTIVE_API_KEYS = 10;

/** Body of the signed `POST /api/merchant/api-keys`. The secret is never part of any body. */
export const createApiKeySchema = z.object({
  name: z.string().trim().min(1, "Enter a name").max(64, "At most 64 characters"),
});

/** Body of the signed `POST /api/merchant/api-keys/[id]/revoke`: nothing but the signature. */
export const revokeApiKeySchema = z.object({});
