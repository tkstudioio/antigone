// Without fee settings signed by the admin the gateway takes no payments. Saved over HTTP, as the admin
// page does it.
import type { SignedActionRecord } from "@/lib/auth/verify-signed-action";
import { asAdmin, type AdminKey } from "./admin-session";
import { arkadeAddressOf } from "./operator";

export const FEE_BPS = 100;

/** The run's fee, paid to the admin's own wallet; returns the settings as the gateway then has them. */
export function saveFeeSettings(key: AdminKey) {
  const feeAddress = arkadeAddressOf(key.pubkey);
  return asAdmin(key, async ({ signed, read }) => {
    await signed("PUT", "/api/admin/settings", { feeBps: FEE_BPS, feeAddress });
    return (await read("/api/admin/settings")) as { feeAddressAction: SignedActionRecord };
  });
}
