import { claimAtWithinBound, type VerifiedPayment } from "@/lib/contract/verify";

/**
 * Where the merchant's check of a payment stands. `verified` is the ONLY thing that may enable a
 * refund, a co-signed release or a renewal: the contract re-derived in this browser and checked
 * against the key held here (`useMerchantKey`), never against the session's pubkey.
 */
export type MerchantVerification =
  | { status: "loading" }
  | { status: "no-contract" }
  | { status: "locked" }
  | { status: "identity-mismatch" }
  | { status: "error"; detail: string }
  | { status: "blocked"; mismatches: string[] }
  | { status: "verified"; verified: VerifiedPayment };

/**
 * The verification once the contract's age is known from its money: a `claimAt` further away than the
 * longest window allows after the first coin fails it (`claimAtWithinBound`). Before, the check could
 * only compare with today, and a date that is too far comes within reach by waiting.
 */
export function anchorVerification(
  verification: MerchantVerification,
  firstSeenMs: number | null
): MerchantVerification {
  if (verification.status !== "verified" || firstSeenMs === null) return verification;
  const { claimAt } = verification.verified.params;
  return claimAtWithinBound(claimAt, Math.floor(firstSeenMs / 1000))
    ? verification
    : { status: "blocked", mismatches: ["timing"] };
}
