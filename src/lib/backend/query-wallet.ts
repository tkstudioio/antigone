import "server-only";

import type { Payment } from "@prisma/client";
import { lenientDb } from "@/db";
import { PAYMENT_TERMS_SELECT, hasSealedTerms } from "@/lib/crypto/payment-seal";
import { UNREADABLE } from "@/lib/crypto/symmetric";

/** The minimal facts the wallet shows about the payment a transaction belongs to. */
export type WalletPaymentMatch = {
  /** The transaction id that matched (one of the payment's `txids`). */
  txid: string;
  id: string;
  description: string;
  reference: string | null;
  status: Payment["status"];
  /** The stored payment is not the one created, or cannot be read: its texts mean nothing. */
  altered: boolean;
};

/**
 * Which of `txids` belong to a payment of this merchant (`GET /api/merchant/wallet/payments`): the
 * wallet uses it to label a payout with the payment it came from. Scoped to the merchant, exactly
 * like the payments list; a txid of someone else's payment, or of none, is simply absent.
 */
export async function lookupMerchantPaymentsByTxids(
  merchantPubkey: string,
  txids: string[]
): Promise<WalletPaymentMatch[]> {
  if (txids.length === 0) return [];
  // `txids` is a JSON string column: a substring match narrows the rows, the exact check below
  // decides.
  const rows = await lenientDb.payment.findMany({
    where: { merchantPubkey, OR: txids.map((txid) => ({ txids: { contains: txid } })) },
    select: { ...PAYMENT_TERMS_SELECT, status: true, txids: true },
  });
  const wanted = new Set(txids);
  const matches: WalletPaymentMatch[] = [];
  for (const row of rows) {
    let own: unknown;
    try {
      own = row.txids ? JSON.parse(row.txids) : [];
    } catch {
      continue;
    }
    if (!Array.isArray(own)) continue;
    const altered = !hasSealedTerms(row);
    for (const txid of own) {
      if (typeof txid === "string" && wanted.has(txid)) {
        matches.push({
          txid,
          id: row.id,
          description: altered ? UNREADABLE : row.description,
          reference: altered ? null : row.reference,
          status: row.status,
          altered,
        });
      }
    }
  }
  return matches;
}
