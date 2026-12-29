// The rate of this moment, for display only: the estimate before "Pay" and the line that says what a
// bitcoin cost. The sats of a payment are never decided here.
import { formatMoney, type Currency, type Price } from "./money";
import { quoteSchema } from "./quote";
import { bitcoinPrice, satsForPrice, symbolsOf, verifyRate, type VerifiedRate } from "./rate";

/**
 * The rate `quotes` give at `nowSec`, verified with the bundled signers, or null: one missing, forged,
 * or older than a rate accepts (120 s).
 */
export function currentRate(
  currency: Currency,
  quotes: unknown,
  nowSec: number
): VerifiedRate | null {
  if (!Array.isArray(quotes)) return null;
  const wanted = symbolsOf(currency).map((symbol) =>
    quotes.find((quote) => quoteSchema.safeParse(quote).data?.symbol === symbol)
  );
  return verifyRate({ fixedAt: nowSec, quotes: wanted }, currency);
}

/** To three significant digits, half up: an estimate must not read as the sum to send. */
export function roundEstimate(sats: number): number {
  const extra = String(sats).length - 3;
  if (extra <= 0) return sats;
  const step = BigInt("1" + "0".repeat(extra));
  return Number(((BigInt(sats) + step / BigInt(2)) / step) * step);
}

/** About how many sats `price` is at `rate`, or null without a price or a rate that gives one. */
export function estimateSats(price: Price, rate: VerifiedRate | null): number | null {
  if (!rate || price.value <= 0) return null;
  try {
    return roundEstimate(satsForPrice(price, rate));
  } catch {
    return null;
  }
}

/** "1 BTC = €45,141.02", or null for a rate that is no price. */
export function rateText(currency: Currency, rate: VerifiedRate): string | null {
  try {
    return `1 BTC = ${formatMoney(bitcoinPrice(currency, rate))}`;
  } catch {
    return null;
  }
}
