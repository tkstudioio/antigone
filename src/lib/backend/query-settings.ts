import "server-only";

import { db } from "@/db";
import { getAdminPubkey } from "@/lib/backend/admin-key";
import { SIGNED_ACTION_SELECT, toSignedActionRecord } from "@/lib/backend/signed-action-record";
import { verifyFeeSettings } from "@/lib/fee-address";
import { addressToScript } from "@/lib/ark/address";
import { gatewayTiming } from "@/lib/config";

/** The gateway cannot take payments yet: the admin has not signed a fee address (or it is invalid). */
export class GatewayNotConfiguredError extends Error {
  constructor(reason: string) {
    super(`Gateway not configured: ${reason}`);
    this.name = "GatewayNotConfiguredError";
  }
}

/**
 * The stored fee column plus the signed action that should have produced it (row id 1). The admin
 * page and the checkout verify the record in the browser; the address exists only in its body.
 */
export async function getSettingsRow() {
  const row = await db.setting.findUnique({
    where: { id: 1 },
    select: {
      feeBps: true,
      feeAddressAction: { select: SIGNED_ACTION_SELECT },
    },
  });
  if (!row) return { settings: null, feeAddressAction: null };
  return {
    settings: { feeBps: row.feeBps },
    feeAddressAction: toSignedActionRecord(row.feeAddressAction),
  };
}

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
  return { arbiterPubkey: getAdminPubkey(), feeAddressAction, network, timing: gatewayTiming() };
}
