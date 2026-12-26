import { apiError } from "@/lib/api-route";
import { signedRoute } from "@/lib/auth/signed-route";
import { getPublicRefundOffer } from "@/lib/backend/query-checkout";
import { buyerReadSchema } from "@/validators/payments";

// POST /api/pay/:id/refund-offer/read — the same answer as `GET /api/pay/:id/refund-offer`, for the payment's
// buyer (signer `payment-buyer`) without the link.
export const POST = signedRoute({
  schema: buyerReadSchema,
  signer: "payment-buyer",
  evidence: false,
  maxBytes: 1024,
  rateLimit: { name: "refund-offer-read", limit: 60, windowMs: 60_000 },
  handler: async ({ params }) => {
    const offer = await getPublicRefundOffer(params.id ?? "");
    if (!offer) return apiError(404, "No refund offer");
    return Response.json(offer, { headers: { "Cache-Control": "no-store" } });
  },
});
