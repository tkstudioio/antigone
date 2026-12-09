import "server-only";

import type { Payment } from "@prisma/client";
import { db } from "@/db";
import type { ExtraCoin } from "@/lib/backend/mutations-sync";
import { config } from "@/lib/config";
import { parseFlags, type PaymentFlag } from "@/lib/payment-flags";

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
  /** Sats of the payment's coin: above `amount` when overpaid, below it when underpaid (flag). */
  paidAmount: number | null;
  /** Watcher flags (docs/lifecycle.md), e.g. `underpaid`, `extra_coin`, `swept`. */
  flags: PaymentFlag[];
  /** Other funded coins at the payment's address, which the merchant may refund before T. */
  extraCoins: ExtraCoin[];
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
    paidAmount: row.paidAmount === null ? null : Number(row.paidAmount),
    flags: parseFlags(row.flags),
    extraCoins: row.extraCoins ? (JSON.parse(row.extraCoins) as ExtraCoin[]) : [],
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
