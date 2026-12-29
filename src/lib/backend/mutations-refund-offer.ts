import "server-only";

import { db } from "@/db";
import { CheckoutConflictError, CheckoutNotFoundError } from "@/lib/backend/mutations-checkout";
import { supportsPartialRefund } from "@/lib/contract/classify";
import { parseItems, validItemRefunds } from "@/lib/payment-items";
import type { RefundOfferInput } from "@/validators/payments";

/** The offer's item breakdown names a line the payment does not have, or more than its total. */
export class RefundItemsError extends Error {
  constructor() {
    super("The refunded items do not match this payment's items");
    this.name = "RefundItemsError";
  }
}

/**
 * Stores the merchant's half of a partial refund (`POST /api/merchant/payments/<id>/refund-offer`):
 * its share of the coin and the Arkade transaction and checkpoints it signed on input 0, for the
 * buyer's receipt to rebuild, review and co-sign. The server validates nothing about the PSBTs: it
 * cannot move funds with them, and the buyer's browser refuses anything that is not exactly the
 * partial refund it builds itself. A new offer replaces the previous one; it cannot be revoked
 * on-chain (a signed offer stays valid until the coin moves), only superseded.
 *
 * Compare-and-set on `status in (paid, disputed)` and ownership. Throws `CheckoutNotFoundError`
 * (unknown payment or another merchant's) and `CheckoutConflictError` (no buyer yet, a contract
 * without the `partialRefund` leaf, or a status that cannot be refunded this way) and
 * `RefundItemsError` (an item breakdown that does not fit the payment's items or its unit). The breakdown is
 * a note: whether it adds up to the buyer's leg is checked by whoever shows it.
 */
export async function storeRefundOffer(
  merchantPubkey: string,
  paymentId: string,
  offer: RefundOfferInput
): Promise<void> {
  const row = await db.payment.findFirst({
    where: { id: paymentId, merchantPubkey },
    select: { buyerPubkey: true, contractLeaves: true, items: true, currency: true },
  });
  if (!row) throw new CheckoutNotFoundError();
  if (!row.buyerPubkey) throw new CheckoutConflictError("No buyer registered for this payment");
  if (!supportsPartialRefund(row.contractLeaves)) {
    throw new CheckoutConflictError(
      "This payment's contract was created before partial refunds existed"
    );
  }
  // Cents on a priced payment, sats on any other: the row decides, not the body.
  if (offer.items && !validItemRefunds(parseItems(row.items), offer.items, row.currency !== null)) {
    throw new RefundItemsError();
  }
  const { count } = await db.payment.updateMany({
    where: { id: paymentId, merchantPubkey, status: { in: ["paid", "disputed"] } },
    data: {
      merchantRefundOffer: JSON.stringify({
        merchantShare: offer.merchantShare,
        psbt: offer.psbt,
        checkpoints: offer.checkpoints,
        ...(offer.items ? { items: offer.items } : {}),
      }),
    },
  });
  if (count === 0) {
    throw new CheckoutConflictError("Only a paid or disputed payment can be partially refunded");
  }
}
