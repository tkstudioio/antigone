import "server-only";

import { db } from "@/db";
import type { AdminSettings } from "@/validators";

/**
 * Store the fee settings of a verified signed admin PUT (`actionId` is that request's evidence row).
 * There is a single row (id 1), created by the first save. The address itself lives only in the
 * signed body the action points at.
 */
export async function saveAdminSettings({ feeBps }: AdminSettings, actionId: number) {
  const data = { feeBps, feeAddressActionId: actionId };
  return db.setting.upsert({
    where: { id: 1 },
    create: { id: 1, ...data },
    update: data,
    select: { id: true },
  });
}
