import { claimAtWithinBound, type VerifiedPayment } from "@/lib/contract/verify";
import { checkRate, type RateCheck } from "@/lib/rate/check";
import type { Price } from "@/lib/rate/money";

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
 * The verification with the check of the payment's rate beside it, null until the contract is
 * verified. Never merged into the mismatches: a bad rate does not pause any action on the money.
 */
export function withRateCheck(
  verification: MerchantVerification,
  payment: { price: Price | null; rate: unknown } | undefined
): MerchantVerification & { rateCheck: RateCheck | null } {
  const rateCheck =
    verification.status === "verified" && payment
      ? checkRate({
          price: payment.price,
          rate: payment.rate,
          params: verification.verified.params,
        })
      : null;
  return { ...verification, rateCheck };
}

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
