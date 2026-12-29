import type { Price } from "@/lib/rate/money";
import { valueAtRate, verifyRate } from "@/lib/rate/rate";

/** How far before the money's arrival the rate may be dated: the server's clock against the indexer's. */
const CLOCK_TOLERANCE_MS = 5 * 60 * 1000;

/**
 * What `sats` of a late payment were worth at the rate read when it was detected, and when that was.
 * Null unless the gateway's `lateRate` verifies for the payment's currency: it is the server's word, and
 * one that does not is not shown.
 */
export function latePaymentWorth(input: {
  lateRate: unknown;
  /** The payment's, only once this browser checked it. */
  price: Price | null;
  sats: number | null;
  /** When money first reached the contract, as the network shows it; null when not read. */
  arrivedMs: number | null;
}): { price: Price; atMs: number } | null {
  const { lateRate, price, sats, arrivedMs } = input;
  if (!price || sats === null) return null;
  const rate = verifyRate(lateRate, price.currency);
  if (!rate) return null;
  const atMs = rate.fixedAt * 1000;
  if (arrivedMs !== null && atMs < arrivedMs - CLOCK_TOLERANCE_MS) return null;
  try {
    return { price: valueAtRate(sats, price.currency, rate), atMs };
  } catch {
    return null;
  }
}
