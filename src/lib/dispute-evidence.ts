import { verifySignedAction, type SignedActionRecord } from "@/lib/auth/verify-signed-action";
import type { Verified } from "@/lib/merchant/settings";
import type { DisputeEnd } from "@/lib/contract/history";
import { SETTLED, type PaymentStatus } from "@/lib/payment-status";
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

const STATUS_OF_END: Record<DisputeEnd, PaymentStatus> = {
  arbitrate: "resolved",
  fallback: "resolved",
  refund: "refunded",
  partialRefund: "refunded",
};

/**
 * What the arbiter's page may show and offer. A contract that only checks out is one the gateway could
 * have invented whole, buyer and merchant keys included: until a funded coin is, or was, in its
 * disputed script (`provesDispute`) nothing is called the buyer's, and nothing is written to those keys.
 */
export function disputeAccess(input: {
  /** The contract passed `verifyDisputeForArbiter`. */
  verified: boolean;
  proven: boolean;
  /** Whether a funded coin sits in the disputed contract now; null while the network was not read. */
  held: boolean | null;
  /** The disputed coin was put on-chain: no verdict can move it. */
  stranded: boolean;
  /** The spend that ended the dispute, as the network shows it (`disputeEndOf`). */
  ended: DisputeEnd | null;
  /** A verdict record signed by this arbiter for this payment. */
  verdictSigned: boolean;
  /** The gateway's word. */
  status: PaymentStatus;
}): {
  trust: "claimed" | "consistent" | "proven";
  chat: boolean;
  /** Funds still there always leave the verdict open: a record without its spend decided nothing. */
  verdictForm: boolean;
  /** Over, so no deadline runs. Never before the network was read and holds no disputed funds. */
  closed: boolean;
  /** The status to show: the gateway's, unless the network shows funds in dispute or how it ended. */
  status: PaymentStatus;
} {
  const { verified, held, ended } = input;
  const proven = verified && input.proven;
  return {
    trust: proven ? "proven" : verified ? "consistent" : "claimed",
    chat: proven,
    verdictForm:
      verified &&
      (held === true ||
        (!input.stranded && !ended && input.status === "disputed" && !input.verdictSigned)),
    closed: held === false && (ended !== null || SETTLED.includes(input.status)),
    status: held ? "disputed" : ended ? STATUS_OF_END[ended] : input.status,
  };
}
