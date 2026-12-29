// The buyer's and the merchant's check of the rate a priced payment was fixed at. It is not part of the
// contract's verification: the rate says nothing about who the contract pays, so a bad one may only
// stop a new payment, never an action on money.
import { TIMING_BOUNDS, testTimingAllowed } from "@/lib/contract/timing";
import { CLAIM_AT_TOLERANCE_SEC } from "@/lib/contract/verify";
import type { Price } from "./money";
import { satsForPrice, verifyRate, type VerifiedRate } from "./rate";

export type RateCheck =
  | { status: "none" } // a sats payment
  | { status: "ok"; price: Price; amount: number; rate: VerifiedRate }
  | { status: "bad"; reason: "signature" | "conversion" | "time" };

/** Never throws: `price` and `rate` are the server's word. */
export function checkRate(input: {
  price: Price | null;
  rate: unknown;
  /** The VERIFIED contract's. */
  params: { amount: number; claimAt: number };
  /** The buyer's own registration time; without one, `claimAt - fixedAt` alone dates the rate. */
  registeredAtSec?: number;
}): RateCheck {
  const { price, params, registeredAtSec } = input;
  if (!price) return { status: "none" };

  const rate = verifyRate(input.rate, price.currency);
  if (!rate) return { status: "bad", reason: "signature" };

  // Written so that a time that is not a number fails.
  const ownTime =
    registeredAtSec === undefined ||
    Math.abs(rate.fixedAt - registeredAtSec) <= CLAIM_AT_TOLERANCE_SEC;
  const window = params.claimAt - rate.fixedAt;
  const { min, max } = TIMING_BOUNDS.disputeWindowSec;
  // Test timing shortens the window, but the contract is still made after its rate.
  const inWindow = testTimingAllowed() ? window > 0 : window >= min && window <= max;
  if (!ownTime || !inWindow) return { status: "bad", reason: "time" };

  let sats: number;
  try {
    sats = satsForPrice(price, rate);
  } catch {
    return { status: "bad", reason: "conversion" };
  }
  if (sats !== params.amount) return { status: "bad", reason: "conversion" };
  return { status: "ok", price, amount: params.amount, rate };
}
