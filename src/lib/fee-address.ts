import { addressToScript } from "@/lib/ark/address";
import { verifySignedAction, type SignedActionRecord } from "@/lib/auth/verify-signed-action";
import {
  signedPrefill,
  type SignedPrefill,
  type SignerKeys,
  type Verified,
} from "@/lib/merchant/settings";
import { adminSettingsSchema, type AdminSettings } from "@/validators";

// NO server-only import: the buyer's browser (checkout) and the admin's browser re-run these checks
// on the signed action the server returned, so a swapped fee address is detected, never trusted.

export type { AdminSettings };

export const FEE_SETTINGS_PATH = "/api/admin/settings";

export type FeeAddressVerification =
  { ok: true; feeAddress: string; feeScript: string } | { ok: false; reason: string };

/**
 * Verify that `action` is the fee-settings change (`PUT /api/admin/settings`) really signed by
 * `arbiterPubkey` (author, method, path, body hash, Schnorr signature), that its body is valid and
 * its address is an Arkade address of the configured network. Returns the fee address and its
 * output script from the SIGNED body only. That the address belongs to the operator's signer key is
 * the checkout's job (it needs the operator info), not checked here.
 */
export function verifyFeeAddress(
  action: SignedActionRecord | null | undefined,
  arbiterPubkey: string,
  audience?: string
): FeeAddressVerification {
  const settings = verifyFeeSettings(action, arbiterPubkey, audience);
  if (!settings.ok) return settings;
  try {
    return {
      ok: true,
      feeAddress: settings.body.feeAddress,
      feeScript: addressToScript(settings.body.feeAddress),
    };
  } catch {
    return { ok: false, reason: "The fee address cannot be decoded" };
  }
}

/**
 * Same verification, returning the whole signed body (fee in basis points and address). `audience`:
 * the gateway origin it must be signed for (default: this one).
 */
export function verifyFeeSettings(
  action: SignedActionRecord | null | undefined,
  arbiterPubkey: string,
  audience?: string
): Verified<AdminSettings> {
  const result = verifySignedAction(
    action,
    { pubkey: arbiterPubkey, method: "PUT", path: FEE_SETTINGS_PATH, audience },
    adminSettingsSchema
  );
  return result.ok ? { ok: true, body: result.body } : { ok: false, reason: result.message };
}

export const FEE_FIELD_LABELS: Record<keyof AdminSettings, string> = {
  feeBps: "fee percentage",
  feeAddress: "fee address",
};

/**
 * The values the server CLAIMS (stored fee column + address read from the record's body without
 * any check), for `feeFormPrefill`'s comparison and read-only display. Null when never configured.
 */
export function claimedFeeSettings(
  settings: { feeBps: number } | null,
  record: SignedActionRecord | null | undefined
): AdminSettings | null {
  if (!settings && !record) return null;
  let feeAddress = "";
  try {
    const parsed: unknown = JSON.parse(record?.body ?? "");
    const value = (parsed as { feeAddress?: unknown } | null)?.feeAddress;
    if (typeof value === "string") feeAddress = value;
  } catch {
    // A missing or malformed body is simply an empty claim: verification will fail on it anyway.
  }
  return { feeBps: settings?.feeBps ?? 0, feeAddress };
}

export type FeeFormPrefill = SignedPrefill<AdminSettings>;

/**
 * Which values may pre-fill the admin's fee form: only a body VERIFIED against the key held in this
 * browser; stored columns of an unverifiable record are returned as `claimed` for display only.
 */
export function feeFormPrefill(
  stored: AdminSettings | null,
  record: SignedActionRecord | null | undefined,
  keys: SignerKeys
): FeeFormPrefill {
  return signedPrefill(stored, record, keys, verifyFeeSettings, FEE_FIELD_LABELS);
}
