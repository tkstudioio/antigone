import { apiError } from "@/lib/api-route";
import { signedRoute } from "@/lib/auth/signed-route";
import { CheckoutConflictError } from "@/lib/backend/mutations-checkout";
import { storeDispute } from "@/lib/backend/mutations-dispute";
import { disputeSchema } from "@/validators/payments";

// POST /api/pay/:id/dispute — the buyer's reason for a dispute its browser already opened on the
// operator (signer `payment-buyer`, the receipt key). Stores the reason only; the status moves when
// the watcher sees the `dispute` transaction.
export const POST = signedRoute({
  schema: disputeSchema,
  signer: "payment-buyer",
  // A reason is at most 2,000 characters (up to ~4 bytes each in UTF-8) plus a txid.
  maxBytes: 16 * 1024,
  // storeBody stays on: the SignedAction body (reason + txid) is the buyer's signed evidence.
  rateLimit: { name: "dispute", limit: 10, windowMs: 60_000 },
  handler: async ({ params, payload, action }) => {
    try {
      await storeDispute(params.id ?? "", payload, action);
      return Response.json({ ok: true });
    } catch (error) {
      if (error instanceof CheckoutConflictError) return apiError(409, error.message);
      throw error;
    }
  },
});
