import { decode } from "light-bolt11-decoder";

import {
  LN_FORWARD_MARGIN_SEC,
  LN_MAX_SATS,
  LN_MIN_SATS,
  LN_MIN_WINDOW_MS,
} from "@/lib/lightning/config";

export type ForwardRefusal = "status" | "claim-soon" | "already-funded" | "already-forwarded";

/** The highest Lightning fee the buyer accepts: 100 sats plus 1% of the amount, rounded up. */
export function maxLightningFee(amount: number): number {
  return 100 + Math.ceil(amount / 100);
}

export function lightningOffered({
  enabled,
  amount,
  remainingMs,
}: {
  enabled: boolean;
  amount: number;
  remainingMs: number;
}): boolean {
  // Comparisons with NaN are false, so a bad input hides the option.
  return (
    enabled &&
    amount >= LN_MIN_SATS &&
    amount <= LN_MAX_SATS &&
    Number.isFinite(remainingMs) &&
    remainingMs >= LN_MIN_WINDOW_MS
  );
}

/** The amount of a BOLT11 invoice in whole sats, or null. */
export function invoiceSats(bolt11: string): number | null {
  try {
    const section = decode(bolt11).sections.find((s) => s.name === "amount") as
      { value?: string } | undefined;
    if (section?.value === undefined) return null;
    const msat = BigInt(section.value);
    return msat % BigInt(1000) === BigInt(0) ? Number(msat / BigInt(1000)) : null;
  } catch {
    return null;
  }
}

/** The payment hash of a BOLT11 invoice (hex), or null when it cannot be read. */
export function invoicePaymentHash(bolt11: string): string | null {
  try {
    const section = decode(bolt11).sections.find((s) => s.name === "payment_hash") as
      { value?: string } | undefined;
    return section?.value ?? null;
  } catch {
    return null;
  }
}

/** What to send to the contract out of `balance`, or null when it does not cover `amount`. */
export function forwardAmount({
  amount,
  balance,
  dust,
}: {
  amount: number;
  balance: number;
  dust: number;
}): number | null {
  if (!(balance >= amount)) return null;
  // Change below dust cannot stay behind: send it too (the contract handles an overpayment).
  const change = balance - amount;
  return change > 0 && change < dust ? balance : amount;
}

/** Why the buyer wallet must not send to the contract now, or null. */
export function forwardRefusal(input: {
  status: string;
  hasContract: boolean;
  paidAmount: number | null;
  claimAtSec: number;
  nowSec: number;
  fundedAtContract: boolean;
  alreadyForwarded: boolean;
}): ForwardRefusal | null {
  if (input.alreadyForwarded) return "already-forwarded";
  if (input.fundedAtContract) return "already-funded";
  const unpaid = input.status === "awaiting_payment" || input.status === "expired";
  if (!unpaid || !input.hasContract || input.paidAmount !== null) return "status";
  const left = input.claimAtSec - input.nowSec;
  if (!Number.isFinite(left) || left < LN_FORWARD_MARGIN_SEC) return "claim-soon";
  return null;
}
