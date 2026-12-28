import { verifySignedAction, type SignedActionRecord } from "@/lib/auth/verify-signed-action";
import type { Verified } from "@/lib/merchant/settings";
import { SETTLED } from "@/lib/payment-status";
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

/**
 * What the arbiter's page may show and offer. A contract that only checks out is one the gateway could
 * have invented whole, buyer and merchant keys included: until a funded coin is, or was, in its
 * disputed script (`provesDispute`) nothing is called the buyer's, and nothing is written to those keys.
 */
export function disputeAccess(input: {
  /** The contract passed `verifyDisputeForArbiter`. */
  verified: boolean;
  proven: boolean;
  /** A funded coin sits in the disputed contract now. */
  coinLive: boolean;
  /** The disputed coin was put on-chain: no verdict can move it. */
  stranded: boolean;
  /** The network shows the spend that ended the dispute (`disputeEndOf`). */
  ended: boolean;
  /** A verdict record signed by this arbiter for this payment. */
  verdictSigned: boolean;
  status: string;
}): {
  trust: "claimed" | "consistent" | "proven";
  chat: boolean;
  /** A live coin always leaves the verdict open: a record without its spend decided nothing. */
  verdictForm: boolean;
  /** Over, so no deadline runs: by the network or, with no coin found, by the gateway's status. */
  closed: boolean;
} {
  const { verified, coinLive } = input;
  const proven = verified && input.proven;
  return {
    trust: proven ? "proven" : verified ? "consistent" : "claimed",
    chat: proven,
    verdictForm:
      verified &&
      (coinLive ||
        (!input.stranded && !input.ended && input.status === "disputed" && !input.verdictSigned)),
    closed: !coinLive && (input.ended || (SETTLED as readonly string[]).includes(input.status)),
  };
}
