import "server-only";

import { db } from "@/db";

/** Suspend (or restore) a merchant. Returns false for an unknown merchant. */
export async function setMerchantSuspended(pubkey: string, suspended: boolean): Promise<boolean> {
  const { count } = await db.merchant.updateMany({
    where: { pubkey },
    data: { suspendedAt: suspended ? new Date() : null },
  });
  return count > 0;
}
