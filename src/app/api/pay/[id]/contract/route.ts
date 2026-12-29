import { apiError, hasPaymentAccess } from "@/lib/api-route";
import { signedRoute } from "@/lib/auth/signed-route";
import {
  CheckoutConflictError,
  CheckoutExpiredError,
  CheckoutNotFoundError,
  InvalidRefundAddressError,
  registerBuyer,
} from "@/lib/backend/mutations-checkout";
import { RateUnavailableError } from "@/lib/backend/rates";
import { GatewayNotConfiguredError } from "@/lib/backend/query-settings";
import { INCOMPLETE_LINK } from "@/lib/link-pin";
import { RATE_UNAVAILABLE_MESSAGE } from "@/lib/rate/messages";
import { registerBuyerSchema } from "@/validators/payments";

// POST /api/pay/:id/contract — the buyer registers the key its browser generated and its refund
// address, signed with that key (no session: the signer is the body's `pubkey`). The server then
// freezes the contract and returns it; the browser verifies it before showing any QR.
export const POST = signedRoute({
  schema: registerBuyerSchema,
  signer: "body-pubkey",
  // Public and unauthenticated: per-IP budget, checked before anything is stored.
  rateLimit: { name: "checkout", limit: 10, windowMs: 60_000 },
  handler: async ({ req, params, payload, action }) => {
    // Whoever registers may read the order from then on: the payment id alone does not make a buyer.
    if (!hasPaymentAccess(req, params.id ?? "")) return apiError(403, INCOMPLETE_LINK);
    try {
      const result = await registerBuyer(
        params.id ?? "",
        payload.pubkey,
        payload.buyerRefundAddress,
        action
      );
      return Response.json(result);
    } catch (error) {
      if (error instanceof CheckoutNotFoundError) return apiError(404, error.message);
      if (error instanceof CheckoutExpiredError) return apiError(410, error.message);
      if (error instanceof CheckoutConflictError) return apiError(409, error.message);
      if (error instanceof InvalidRefundAddressError) return apiError(422, error.message);
      if (error instanceof RateUnavailableError) {
        return apiError(503, `${RATE_UNAVAILABLE_MESSAGE} Try again in a moment.`);
      }
      if (error instanceof GatewayNotConfiguredError) {
        console.error("[pay/contract]", error.message);
        return apiError(503, "The gateway cannot take payments right now");
      }
      throw error;
    }
  },
});
