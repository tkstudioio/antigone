import { verifySignedAction, type SignedActionRecord } from "@/lib/auth/verify-signed-action";
import type { Verified } from "@/lib/merchant/settings";
import {
  disputeSchema,
  verdictSchema,
  type DisputeInput,
  type VerdictInput,
} from "@/validators/payments";

// NO server-only import: the arbiter's browser re-runs these on the records the gateway returned, so
// a reason the buyer never wrote, or one written for another payment, is never shown as evidence.

/**
 * The buyer's reason, from the SIGNED body of `POST /api/pay/<id>/dispute`. `buyerPk` must come from
 * the verified contract parameters, never from the gateway's own field.
 */
export function verifyDisputeReason(
  record: SignedActionRecord | null | undefined,
  buyerPk: string,
  paymentId: string
): Verified<DisputeInput> {
  const result = verifySignedAction(
    record,
    { pubkey: buyerPk, path: `/api/pay/${paymentId}/dispute` },
    disputeSchema
  );
  return result.ok ? { ok: true, body: result.body } : { ok: false, reason: result.message };
}

/** The verdict record, signed by the arbiter key held in this browser for this payment. */
export function verifyVerdictRecord(
  record: SignedActionRecord | null | undefined,
  arbiterPk: string,
  paymentId: string
): Verified<VerdictInput> {
  const result = verifySignedAction(
    record,
    { pubkey: arbiterPk, path: `/api/admin/disputes/${paymentId}/verdict` },
    verdictSchema
  );
  return result.ok ? { ok: true, body: result.body } : { ok: false, reason: result.message };
}
