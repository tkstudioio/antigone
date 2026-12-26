import "server-only";

import { lenientDb } from "@/db";
import { getAdminPubkey } from "@/lib/backend/admin-key";
import {
  SIGNED_ACTION_SELECT,
  actionOf,
  toSignedActionRecord,
} from "@/lib/backend/signed-action-record";
import type { SignedActionRecord } from "@/lib/auth/verify-signed-action";
import { FEE_SETTINGS_PATH, verifyFeeSettings } from "@/lib/fee-address";
import { addressToScript } from "@/lib/ark/address";
import { GatewayNotConfiguredError, gatewayTiming } from "@/lib/config";

export { GatewayNotConfiguredError };

/**
 * The stored fee column plus the signed action that should have produced it (row id 1). The admin
 * page and the checkout verify the record in the browser; the address exists only in its body.
 */
export async function getSettingsRow() {
  const row = await lenientDb.setting.findUnique({
    where: { id: 1 },
    select: {
      feeBps: true,
      feeAddressAction: { select: SIGNED_ACTION_SELECT },
    },
  });
  if (!row) return { settings: null, feeAddressAction: null };
  return {
    settings: { feeBps: row.feeBps },
    feeAddressAction: actionOf(toSignedActionRecord(row.feeAddressAction), {
      method: "PUT",
      path: FEE_SETTINGS_PATH,
    }),
  };
}

/**
 * A fee settings record to publish: one really signed, by the key it names, as fee settings. Whether that key
 * is the arbiter's is for the reader to check against its own pin (after a rotation, older payments carry
 * settings signed by the previous one). Anything else is null: it is not evidence, and may be somebody's data.
 */
export const publicFeeAction = (record: SignedActionRecord | null): SignedActionRecord | null =>
  record && verifyFeeSettings(record, record.pubkey).ok ? record : null;

/**
 * The fee configuration payments are built from. Re-verifies the stored signed action against
 * `ADMIN_PUBKEY` on every call, so a tampered row never reaches a contract. The fee percentage
 * comes from the SIGNED body. Throws `GatewayNotConfiguredError` when nothing valid is configured.
 */
export async function getFeeConfig(): Promise<{
  feeBps: number;
  feeAddress: string;
  feeScript: string;
  feeAddressActionId: number;
}> {
  const arbiter = getAdminPubkey();
  if (!arbiter) throw new GatewayNotConfiguredError("ADMIN_PUBKEY is not set");

  const { settings, feeAddressAction } = await getSettingsRow();
  if (!settings) throw new GatewayNotConfiguredError("no fee settings saved");
  if (!feeAddressAction) throw new GatewayNotConfiguredError("no signed fee address");

  const verified = verifyFeeSettings(feeAddressAction, arbiter);
  if (!verified.ok) {
    throw new GatewayNotConfiguredError(`the fee address action is invalid (${verified.reason})`);
  }
  return {
    feeBps: verified.body.feeBps,
    feeAddress: verified.body.feeAddress,
    feeScript: addressToScript(verified.body.feeAddress),
    feeAddressActionId: feeAddressAction.id,
  };
}

/**
 * What the unauthenticated `GET /api/public/config` returns: nothing secret. `timing` is the
 * gateway-wide contract timing (seconds) the checkout checks a contract's dates against.
 */
export async function getPublicConfig(network: string) {
  const { feeAddressAction } = await getSettingsRow();
  return {
    arbiterPubkey: getAdminPubkey(),
    feeAddressAction: publicFeeAction(feeAddressAction),
    network,
    timing: gatewayTiming(),
  };
}
