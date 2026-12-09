import "server-only";

import type { Payment } from "@prisma/client";
import { db } from "@/db";
import { config } from "@/lib/config";

/** What the public API returns for a payment (`POST` and `GET /api/v1/payments`). */
export type PaymentDto = {
  id: string;
  reference: string | null;
  status: Payment["status"];
  checkoutUrl: string;
  amount: number;
  fee: number;
  expiresAt: string;
  contractAddress: string | null;
  paidAt: string | null;
  /** Sats of the coin that paid: may differ from `amount` (overpaid, or short within the renewal budget). */
  paidAmount: number | null;
  settledAt: string | null;
  txids: string[];
};

const iso = (date: Date | null) => (date ? date.toISOString() : null);

export function toPaymentDto(row: Payment): PaymentDto {
  return {
    id: row.id,
    reference: row.reference,
    status: row.status,
    checkoutUrl: `${config.appUrl}/pay/${row.id}`,
    amount: row.amount,
    fee: row.fee,
    expiresAt: row.expiresAt.toISOString(),
    contractAddress: row.contractAddress,
    paidAt: iso(row.paidAt),
    paidAmount: row.paidAmount,
    settledAt: iso(row.settledAt),
    txids: row.txids ? (JSON.parse(row.txids) as string[]) : [],
  };
}

/** A payment of this merchant, or null (unknown id and someone else's payment look the same). */
export async function getPaymentForMerchant(
  merchantPubkey: string,
  id: string
): Promise<PaymentDto | null> {
  const row = await db.payment.findFirst({ where: { id, merchantPubkey } });
  return row ? toPaymentDto(row) : null;
}
