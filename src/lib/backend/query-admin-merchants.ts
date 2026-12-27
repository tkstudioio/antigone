import "server-only";

import { db, lenientDb } from "@/db";

export const ADMIN_MERCHANTS_PAGE_SIZE = 20;

export type AdminMerchantRow = {
  pubkey: string;
  displayName: string;
  payoutAddress: string;
  suspendedAt: string | null;
  createdAt: string;
  paymentCount: number;
};

/** All merchants, newest first, paginated (`GET /api/admin/merchants`). */
export async function listAdminMerchants(
  page: number,
  pageSize = ADMIN_MERCHANTS_PAGE_SIZE
): Promise<{ data: AdminMerchantRow[]; total: number; pageSize: number }> {
  const [rows, total] = await Promise.all([
    lenientDb.merchant.findMany({
      orderBy: [{ createdAt: "desc" }, { pubkey: "desc" }],
      skip: (page - 1) * pageSize,
      take: pageSize,
      include: { _count: { select: { payments: true } } },
    }),
    db.merchant.count(),
  ]);
  return {
    data: rows.map((m) => ({
      pubkey: m.pubkey,
      displayName: m.displayName,
      payoutAddress: m.payoutAddress,
      suspendedAt: m.suspendedAt?.toISOString() ?? null,
      createdAt: m.createdAt.toISOString(),
      paymentCount: m._count.payments,
    })),
    total,
    pageSize,
  };
}
