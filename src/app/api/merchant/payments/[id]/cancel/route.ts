import { z } from "zod";
import { apiError } from "@/lib/api-route";
import { signedRoute } from "@/lib/auth/signed-route";
import { cancelPayment } from "@/lib/backend/mutations-payments";

// POST /api/merchant/payments/:id/cancel — invalidate a payment link nobody opened (signer
// `merchant`: the dashboard session or the app's key): `created → expired`. 409 once the buyer
// started paying (a coin may be on its way).
export const POST = signedRoute({
  schema: z.object({}),
  signer: "merchant",
  handler: async ({ pubkey, params }) => {
    const result = await cancelPayment(pubkey, params.id ?? "");
    if (result === "not-found") return apiError(404, "Payment not found");
    if (result === "not-cancellable") {
      return apiError(409, "Only a payment link nobody opened can be cancelled");
    }
    return Response.json({ ok: true });
  },
});
