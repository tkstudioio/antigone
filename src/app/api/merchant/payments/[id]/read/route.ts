import { apiError } from "@/lib/api-route";
import { signedRoute } from "@/lib/auth/signed-route";
import { getMerchantPaymentDetail } from "@/lib/backend/query-payments";
import { merchantPaymentReadSchema } from "@/validators/payments";

// POST /api/merchant/payments/:id/read — one payment of the signed merchant with the evidence its
// app verifies; the same answer as `GET /api/merchant/payments/:id`. A signed POST for the same
// reason as `/api/chat/[id]/read`: no session cookie in the app and no signed GETs in this repo.
// Another merchant's payment is a 404.
export const POST = signedRoute({
  schema: merchantPaymentReadSchema,
  signer: "merchant",
  storeBody: false,
  maxBytes: 1024,
  rateLimit: { name: "merchant-read", limit: 120, windowMs: 60_000 },
  handler: async ({ pubkey, params }) => {
    const payment = await getMerchantPaymentDetail(pubkey, params.id ?? "");
    if (!payment) return apiError(404, "Payment not found");
    return Response.json(payment, { headers: { "Cache-Control": "no-store" } });
  },
});
