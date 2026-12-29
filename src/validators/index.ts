import { z } from "zod";
import { isArkadeAddress } from "@/lib/ark/address";
import { passphraseProblem } from "@/lib/auth/passphrase";
import { NOT_WELL_FORMED, isWellFormed } from "@/lib/payment-items";
import { linkTtlMinutesSchema, returnUrlSchema } from "@/lib/payment-link";
import { CURRENCIES } from "@/lib/rate/money";

/** A NEW passphrase (account creation). Signing in and restoring accept any existing one. */
export const newPassphraseSchema = z.string().superRefine((value, ctx) => {
  const problem = passphraseProblem(value);
  if (problem) ctx.addIssue({ code: "custom", message: problem });
});

/** Compressed secp256k1 pubkey, lowercase hex (33 bytes): the only accepted form for an identity. */
export const pubkeySchema = z.string().regex(/^0[23][0-9a-f]{64}$/, "Invalid public key");

export const USERNAME_MIN_LENGTH = 2;
export const USERNAME_MAX_LENGTH = 32;

/** ASCII and accented Latin letters, ASCII digits, space, `.`, `_` and `-`. */
const USERNAME_CHARS = /^[A-Za-z\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u017F0-9 ._-]*$/;

/** Role and brand names nobody may take, compared without case, spaces, `.`, `_` and `-`. */
const RESERVED_USERNAMES = new Set([
  "admin",
  "administrator",
  "antigone",
  "antigonepay",
  "arbiter",
  "moderator",
  "official",
  "root",
  "security",
  "support",
  "system",
  "tkstudio",
]);

/**
 * Username rule shared by the create/restore forms and the register endpoint. The value is NFKC
 * normalized, trimmed and its inner whitespace collapsed to one space before it is checked; only
 * {@link USERNAME_CHARS} are accepted (no look-alike alphabets, no invisible characters).
 */
export const usernameSchema = z
  .string()
  .transform((value) => value.normalize("NFKC").replace(/\s+/g, " ").trim())
  .pipe(
    z
      .string()
      .min(USERNAME_MIN_LENGTH, `Username must be at least ${USERNAME_MIN_LENGTH} characters`)
      .max(USERNAME_MAX_LENGTH, `Username must be at most ${USERNAME_MAX_LENGTH} characters`)
      .regex(USERNAME_CHARS, "Use only Latin letters, digits, spaces, dots, _ and -")
      .refine(
        (value) => !RESERVED_USERNAMES.has(value.toLowerCase().replace(/[ ._-]/g, "")),
        "This username is reserved"
      )
  );

/** Drops control and invisible format characters (zero-width, bidi overrides, BOM). */
const stripInvisible = (value: string) => value.replace(/[\p{Cc}\p{Cf}]/gu, "");

export const loginSchema = z.object({
  pubkey: pubkeySchema,
  nonce: z.string().min(1),
  signature: z.string().min(1),
});

export const challengeSchema = z.object({
  pubkey: pubkeySchema,
});

export const registerSchema = z.object({
  pubkey: pubkeySchema,
  username: usernameSchema,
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

/**
 * Body of the signed `PUT /api/merchant/settings`: the whole public settings state, every time.
 * Its evidence is what the checkout shows buyers, so it never carries the webhook URL.
 */
export const merchantSettingsSchema = z.object({
  displayName: z
    .string()
    .transform(stripInvisible)
    .pipe(
      z
        .string()
        .trim()
        .min(1, "Enter a display name")
        .max(64, "At most 64 characters")
        .refine(isWellFormed, NOT_WELL_FORMED)
    ),
  payoutAddress: arkadeAddressSchema,
});

export type MerchantSettings = z.infer<typeof merchantSettingsSchema>;

export const webhookUrlSchema = z
  .string()
  .max(2048)
  .refine(isAllowedWebhookUrl, "Use an https URL (http is only allowed for localhost)");

/** Body of the signed `PUT /api/merchant/webhook`: the webhook URL, or `null` to turn it off. */
export const merchantWebhookSchema = z.object({ webhookUrl: webhookUrlSchema.nullable() });

export type MerchantWebhook = z.infer<typeof merchantWebhookSchema>;

/**
 * Body of the signed `PUT /api/merchant/checkout-settings`: the defaults of new payments. The link
 * lifetime in minutes (null: the gateway default) and where the pay page links back to after a
 * payment or without one (null: no link). Every save sends all three. The currency of new payments (null: sats) may
 * be left out, which keeps the stored one (older apps send only the three). Its own action: the payout body the checkout
 * verifies must stay exactly `{ displayName, payoutAddress }`.
 */
export const merchantCheckoutSettingsSchema = z.object({
  defaultLinkTtlMinutes: linkTtlMinutesSchema.nullable(),
  defaultSuccessUrl: returnUrlSchema.nullable(),
  defaultCancelUrl: returnUrlSchema.nullable(),
  defaultCurrency: z.enum(CURRENCIES).nullable().optional(),
});

export type MerchantCheckoutSettings = z.infer<typeof merchantCheckoutSettingsSchema>;

/** Body of the signed `POST /api/merchant/webhook-secret` (rotate): nothing but the signature. */
export const rotateWebhookSecretSchema = z.object({});

/** Body of the signed `POST /api/merchant/webhook-secret/reveal`: nothing but the signature. */
export const revealWebhookSecretSchema = z.object({});

/** Query of `GET /api/merchant/webhook-deliveries`. */
export const webhookDeliveriesQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(10_000).default(1),
});

/** Query of `GET /api/admin/merchants`. */
export const adminMerchantsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(10_000).default(1),
});

/** Query of `GET /api/admin/disputes`: the default view is disputed payments, `attention` swept ones. */
export const adminDisputesQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  filter: z.enum(["disputed", "attention"]).default("disputed"),
});

/** Body of the signed `POST /api/admin/merchants/[pubkey]/suspend`. */
export const suspendMerchantSchema = z.object({ suspended: z.boolean() });

export const MAX_ACTIVE_API_KEYS = 10;

/** Body of the signed `POST /api/merchant/api-keys`. The secret is never part of any body. */
export const createApiKeySchema = z.object({
  name: z.string().trim().min(1, "Enter a name").max(64, "At most 64 characters"),
});

/** Body of the signed `POST /api/merchant/api-keys/[id]/revoke`: nothing but the signature. */
export const revokeApiKeySchema = z.object({});

export const MAX_FEE_BPS = 1000;

/** Gateway fee in basis points (1 bps = 0.01%), an integer between 0 and 10% included. */
export const feeBpsSchema = z
  .number()
  .int("The fee must be a whole number of basis points")
  .min(0, "The fee cannot be negative")
  .max(MAX_FEE_BPS, `The fee is at most ${MAX_FEE_BPS} basis points (10%)`);

/**
 * Body of the signed `PUT /api/admin/settings`: the whole gateway fee state, every time. The fee
 * address in it is what buyers' browsers verify against the arbiter key.
 */
export const adminSettingsSchema = z.object({
  feeBps: feeBpsSchema,
  feeAddress: arkadeAddressSchema,
});

export type AdminSettings = z.infer<typeof adminSettingsSchema>;
