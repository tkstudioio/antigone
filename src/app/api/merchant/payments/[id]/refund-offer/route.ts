import { apiError } from "@/lib/api-route";
import { signedRoute } from "@/lib/auth/signed-route";
import { CheckoutConflictError, CheckoutNotFoundError } from "@/lib/backend/mutations-checkout";
import { RefundItemsError, storeRefundOffer } from "@/lib/backend/mutations-refund-offer";
import { refundOfferSchema } from "@/validators/payments";

// POST /api/merchant/payments/:id/refund-offer — the merchant's half of a partial refund: its
// share of the coin and the Arkade transaction and checkpoints it signed on input 0 (signer
// `merchant`: the dashboard's session, or the app's `x-request-pubkey`). The buyer's receipt rebuilds, reviews and co-signs it (R-P2-32 one round).
export const POST = signedRoute({
  schema: refundOfferSchema,
  signer: "merchant",
  // A signed partial refund measures about 3 KB (one ~1.5 KB PSBT and one checkpoint).
  maxBytes: 48 * 1024,
  // The PSBTs are stored once, in Payment.merchantRefundOffer (the evidence the buyer's browser
  // checks): the SignedAction row keeps only the body hash.
  storeBody: false,
  handler: async ({ pubkey, params, payload }) => {
    try {
      await storeRefundOffer(pubkey, params.id ?? "", payload);
      return Response.json({ ok: true });
    } catch (error) {
      if (error instanceof CheckoutNotFoundError) return apiError(404, error.message);
      if (error instanceof CheckoutConflictError) return apiError(409, error.message);
      if (error instanceof RefundItemsError) return apiError(422, error.message);
      throw error;
    }
  },
});
