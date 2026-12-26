import type { z } from "zod";
import { verifySignedAction, type SignedActionRecord } from "@/lib/auth/verify-signed-action";
import {
  merchantSettingsSchema,
  merchantWebhookSchema,
  type MerchantSettings,
  type MerchantWebhook,
} from "@/validators";

// NO server-only import: the dashboard re-runs these checks in the browser on what the server
// returned, so a tampered database row or a lying API response is flagged instead of trusted.

export type { MerchantSettings, MerchantWebhook };

export const MERCHANT_SETTINGS_PATH = "/api/merchant/settings";
export const MERCHANT_WEBHOOK_PATH = "/api/merchant/webhook";

export type Verified<T> = { ok: true; body: T } | { ok: false; reason: string };

function verifyPut<T>(
  record: SignedActionRecord | null | undefined,
  merchantPubkey: string,
  path: string,
  schema: z.ZodType<T>,
  audience?: string
): Verified<T> {
  const result = verifySignedAction(
    record,
    { pubkey: merchantPubkey, method: "PUT", path, audience },
    schema
  );
  return result.ok ? { ok: true, body: result.body } : { ok: false, reason: result.message };
}

/**
 * Verify that `record` is a settings change really signed by `merchantPubkey` (author, method
 * `PUT`, path, hash, Schnorr signature) and return the settings from its SIGNED body. `audience`: the
 * gateway origin it must be signed for (default: this one).
 */
export function verifyMerchantSettings(
  record: SignedActionRecord | null | undefined,
  merchantPubkey: string,
  audience?: string
): Verified<MerchantSettings> {
  return verifyPut(
    record,
    merchantPubkey,
    MERCHANT_SETTINGS_PATH,
    merchantSettingsSchema,
    audience
  );
}

const PAYOUT_BODY_KEYS = ["displayName", "payoutAddress"];

/**
 * True when the record's signed body is exactly `{ displayName, payoutAddress }`. Settings saved
 * before the payout/webhook split also carried `webhookUrl` in the same signed body; such a body
 * must never be shown to buyers (it would leak the merchant's webhook URL), and the signed bytes
 * cannot be trimmed without breaking the signature. The server publishes only records that pass
 * this, and the checkout re-checks it.
 */
export function isPayoutOnlyAction(record: SignedActionRecord | null | undefined): boolean {
  if (!record?.body) return false;
  try {
    const parsed: unknown = JSON.parse(record.body);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return false;
    const keys = Object.keys(parsed).sort();
    return (
      keys.length === PAYOUT_BODY_KEYS.length && keys.every((k, i) => k === PAYOUT_BODY_KEYS[i])
    );
  } catch {
    return false;
  }
}

/**
 * The merchant's payout terms as the checkout trusts them: a settings action signed by
 * `merchantPubkey` whose body is exactly `{ displayName, payoutAddress }`.
 */
export function verifyPayoutAction(
  record: SignedActionRecord | null | undefined,
  merchantPubkey: string,
  audience?: string
): Verified<MerchantSettings> {
  if (record && !isPayoutOnlyAction(record)) {
    return { ok: false, reason: "The signed payout settings carry fields other than the payout" };
  }
  return verifyMerchantSettings(record, merchantPubkey, audience);
}

/** Same as `verifyMerchantSettings`, for the webhook action (`PUT /api/merchant/webhook`). */
export function verifyMerchantWebhook(
  record: SignedActionRecord | null | undefined,
  merchantPubkey: string
): Verified<MerchantWebhook> {
  return verifyPut(record, merchantPubkey, MERCHANT_WEBHOOK_PATH, merchantWebhookSchema);
}

/**
 * The two identities an integrity check looks at. The expected signer is ALWAYS `browserPubkey`,
 * derived from the private key held in this browser; `sessionPubkey` is only what the server says.
 */
export type SignerKeys = { browserPubkey: string | null; sessionPubkey: string };

export const SETTINGS_FIELD_LABELS: Record<keyof MerchantSettings, string> = {
  displayName: "display name",
  payoutAddress: "payout address",
};

export const WEBHOOK_FIELD_LABELS: Record<keyof MerchantWebhook, string> = {
  webhookUrl: "webhook URL",
};

export type SignedPrefill<T> =
  /** No key unlocked on this device: nothing can be verified, prefill nothing. */
  | { status: "locked"; prefill: null }
  /** The server's session reports another pubkey than the browser key: prefill nothing. */
  | { status: "identity-mismatch"; prefill: null; reason: string }
  /** Nothing stored yet: empty form. */
  | { status: "none"; prefill: null }
  /** Stored columns match the verified signed body. */
  | { status: "ok"; prefill: T }
  /** Signature valid but the stored columns differ: prefill from the SIGNED body. */
  | { status: "mismatch"; prefill: T; reason: string }
  /** Signature invalid or record missing: prefill NOTHING; `claimed` is for display only. */
  | { status: "unverified"; prefill: null; reason: string; claimed: T };

export type SettingsFormPrefill = SignedPrefill<MerchantSettings>;
export type WebhookFormPrefill = SignedPrefill<MerchantWebhook>;

/**
 * Decide which values may pre-fill a form. Only values from a body VERIFIED against the browser's
 * own key are ever used; the stored columns of an unverifiable record are untrusted and are
 * returned as `claimed` for read-only display, so the merchant can never re-sign an attacker's
 * values by pressing save.
 */
export function signedPrefill<T extends Record<string, unknown>>(
  stored: T | null,
  record: SignedActionRecord | null | undefined,
  keys: SignerKeys,
  verify: (record: SignedActionRecord | null | undefined, pubkey: string) => Verified<T>,
  labels: Record<keyof T, string>
): SignedPrefill<T> {
  if (!keys.browserPubkey) return { status: "locked", prefill: null };
  if (keys.sessionPubkey !== keys.browserPubkey) {
    return {
      status: "identity-mismatch",
      prefill: null,
      reason: "The server reports a different account than the key unlocked in this browser.",
    };
  }
  if (!stored) return { status: "none", prefill: null };

  const verified = verify(record, keys.browserPubkey);
  if (!verified.ok) {
    return {
      status: "unverified",
      prefill: null,
      claimed: stored,
      reason: `Signature invalid: ${verified.reason}`,
    };
  }
  const differing = (Object.keys(labels) as (keyof T)[]).filter(
    (key) => stored[key] !== verified.body[key]
  );
  if (differing.length === 0) return { status: "ok", prefill: verified.body };
  return {
    status: "mismatch",
    prefill: verified.body,
    reason: `The stored ${differing.map((key) => labels[key]).join(", ")} differs from what you signed.`,
  };
}

/** Prefill decision for the settings form (display name + payout address). */
export function settingsFormPrefill(
  stored: MerchantSettings | null,
  record: SignedActionRecord | null | undefined,
  keys: SignerKeys
): SettingsFormPrefill {
  return signedPrefill(stored, record, keys, verifyMerchantSettings, SETTINGS_FIELD_LABELS);
}

/**
 * Prefill decision for the webhook form. Pass `stored = null` when there is neither a URL nor a
 * webhook action (never configured); a stored URL without a verifiable action is `unverified`.
 */
export function webhookFormPrefill(
  stored: MerchantWebhook | null,
  record: SignedActionRecord | null | undefined,
  keys: SignerKeys
): WebhookFormPrefill {
  return signedPrefill(stored, record, keys, verifyMerchantWebhook, WEBHOOK_FIELD_LABELS);
}
