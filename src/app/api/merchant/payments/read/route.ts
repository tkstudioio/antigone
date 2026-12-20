import { signedRoute } from "@/lib/auth/signed-route";
import { listMerchantPayments } from "@/lib/backend/query-payments";
import { merchantPaymentsQuerySchema } from "@/validators/payments";

// POST /api/merchant/payments/read — the signed merchant's payments, newest first; the same answer
// as `GET /api/merchant/payments`. A signed POST because the mobile app has no session cookie and
// this repo has no signed GETs (the proxy requires signature headers on mutating requests only; the
// same pattern as `/api/chat/[id]/read`). Body: `{ page?, status?, search? }`.
export const POST = signedRoute({
  schema: merchantPaymentsQuerySchema,
  signer: "merchant",
  storeBody: false,
  maxBytes: 1024,
  rateLimit: { name: "merchant-read", limit: 120, windowMs: 60_000 },
  handler: async ({ pubkey, payload }) =>
    Response.json(await listMerchantPayments(pubkey, payload), {
      headers: { "Cache-Control": "no-store" },
    }),
});
