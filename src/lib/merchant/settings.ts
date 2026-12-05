import { verifySignedAction, type SignedActionRecord } from "@/lib/auth/verify-signed-action";
import { merchantSettingsSchema, type MerchantSettings } from "@/validators";

// NO server-only import: the dashboard re-runs these checks in the browser on what the server
// returned, so a tampered database row or a lying API response is flagged instead of trusted.

export type { MerchantSettings };

export const MERCHANT_SETTINGS_PATH = "/api/merchant/settings";

export type VerifiedSettings =
  { ok: true; settings: MerchantSettings } | { ok: false; reason: string };

/**
 * Verify that `record` is a settings change really signed by the merchant (author, method `PUT`,
 * path, hash, Schnorr signature) and return the settings from its SIGNED body.
 */
export function verifyMerchantSettings(
  record: SignedActionRecord | null | undefined,
  merchantPubkey: string
): VerifiedSettings {
  const result = verifySignedAction(
    record,
    { pubkey: merchantPubkey, method: "PUT", path: MERCHANT_SETTINGS_PATH },
    merchantSettingsSchema
  );
  return result.ok ? { ok: true, settings: result.body } : { ok: false, reason: result.message };
}

export type StoredSettings = MerchantSettings;

const FIELD_LABELS: Record<keyof MerchantSettings, string> = {
  displayName: "display name",
  payoutAddress: "payout address",
  webhookUrl: "webhook URL",
};

export type SettingsFormPrefill =
  /** No merchant row yet: empty form. */
  | { status: "none"; prefill: null }
  /** Stored columns match the verified signed body. */
  | { status: "ok"; prefill: MerchantSettings }
  /** Signature valid but the stored columns differ: prefill from the SIGNED body. */
  | { status: "mismatch"; prefill: MerchantSettings; reason: string }
  /** Signature invalid or record missing: prefill NOTHING; `claimed` is for display only. */
  | { status: "unverified"; prefill: null; reason: string; claimed: MerchantSettings };

/**
 * Decide which values may pre-fill the settings forms. Only values from a VERIFIED signed body are
 * ever used; the stored columns of an unverifiable record are untrusted and are returned as
 * `claimed` for read-only display, so the merchant can never re-sign an attacker's values by
 * pressing save.
 */
export function settingsFormPrefill(
  stored: StoredSettings | null,
  record: SignedActionRecord | null | undefined,
  merchantPubkey: string
): SettingsFormPrefill {
  if (!stored) return { status: "none", prefill: null };
  const verified = verifyMerchantSettings(record, merchantPubkey);
  if (!verified.ok) {
    return {
      status: "unverified",
      prefill: null,
      claimed: stored,
      reason: `Signature invalid: ${verified.reason}`,
    };
  }
  const integrity = checkMerchantSettingsIntegrity(stored, record, merchantPubkey);
  return integrity.ok
    ? { status: "ok", prefill: verified.settings }
    : { status: "mismatch", prefill: verified.settings, reason: integrity.reason };
}

/**
 * Compare the settings columns the server returned against the signed body. Any failed verification
 * or any differing field means the stored state is not what the merchant signed.
 */
export function checkMerchantSettingsIntegrity(
  stored: StoredSettings,
  record: SignedActionRecord | null | undefined,
  merchantPubkey: string
): { ok: true } | { ok: false; reason: string } {
  const verified = verifyMerchantSettings(record, merchantPubkey);
  if (!verified.ok)
    return { ok: false, reason: `Signed settings cannot be verified: ${verified.reason}` };

  const differing = (Object.keys(FIELD_LABELS) as (keyof MerchantSettings)[]).filter(
    (key) => stored[key] !== verified.settings[key]
  );
  if (differing.length > 0) {
    return {
      ok: false,
      reason: `The stored ${differing.map((key) => FIELD_LABELS[key]).join(", ")} differs from what you signed.`,
    };
  }
  return { ok: true };
}
