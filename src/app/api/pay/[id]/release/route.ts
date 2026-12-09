import { apiError } from "@/lib/api-route";
import { signedRoute } from "@/lib/auth/signed-route";
import { CheckoutConflictError, storeBuyerRelease } from "@/lib/backend/mutations-checkout";
import { buyerReleaseSchema } from "@/validators/payments";

// POST /api/pay/:id/release — the buyer's half of a release (receipt page): the Arkade transaction
// and its checkpoints, signed on input 0 by the payment's buyer key (signer `payment-buyer`). The
// merchant's browser co-signs, submits and finalizes (one round each, R-P2-32).
export const POST = signedRoute({
  schema: buyerReleaseSchema,
  signer: "payment-buyer",
  maxBytes: 160 * 1024,
  // Public: per-IP budget, checked before the payment lookup and anything stored.
  rateLimit: { name: "release", limit: 10, windowMs: 60_000 },
  handler: async ({ params, payload }) => {
    try {
      await storeBuyerRelease(params.id ?? "", payload);
      return Response.json({ ok: true });
    } catch (error) {
      if (error instanceof CheckoutConflictError) return apiError(409, error.message);
      throw error;
    }
  },
});
