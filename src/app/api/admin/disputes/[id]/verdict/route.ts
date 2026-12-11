import { apiError } from "@/lib/api-route";
import { signedRoute } from "@/lib/auth/signed-route";
import { CheckoutConflictError, CheckoutNotFoundError } from "@/lib/backend/mutations-checkout";
import { storeVerdict } from "@/lib/backend/mutations-dispute";
import { verdictSchema } from "@/validators/payments";

// POST /api/admin/disputes/:id/verdict — the arbiter's record of the verdict its browser already
// submitted to the operator (signer `admin`, the arbiter key). Stores the evidence only; the
// status moves when the watcher sees the `arbitrate` transaction. No per-IP bucket: admin session.
export const POST = signedRoute({
  schema: verdictSchema,
  signer: "admin",
  maxBytes: 4 * 1024,
  // storeBody stays on: the SignedAction body (buyerAmount + txid) is the arbiter's signed evidence.
  handler: async ({ params, action }) => {
    try {
      await storeVerdict(params.id ?? "", action);
      return Response.json({ ok: true });
    } catch (error) {
      if (error instanceof CheckoutNotFoundError) return apiError(404, error.message);
      if (error instanceof CheckoutConflictError) return apiError(409, error.message);
      throw error;
    }
  },
});
