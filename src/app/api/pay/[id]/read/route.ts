import { paymentResponse } from "@/lib/api-route";
import { signedRoute } from "@/lib/auth/signed-route";
import { getCheckoutView } from "@/lib/backend/query-checkout";
import { buyerReadSchema } from "@/validators/payments";

// POST /api/pay/:id/read — the full checkout view for the payment's buyer (signer `payment-buyer`), who has
// the receipt code but maybe not the link any more. A signed POST for the same reason as
// `/api/chat/[id]/read`: this repo has no signed GETs. Only the nonce is kept.
export const POST = signedRoute({
  schema: buyerReadSchema,
  signer: "payment-buyer",
  evidence: false,
  maxBytes: 1024,
  // A receipt open without its link polls every 10 s, and a shop's customers may share one address.
  rateLimit: { name: "pay-read", limit: 240, windowMs: 60_000 },
  handler: ({ params }) => paymentResponse(getCheckoutView(params.id ?? "")),
});
