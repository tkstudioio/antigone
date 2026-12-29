// The rate a price was fixed at: DIA's signed quotes and the second they were used. The server, the
// browsers and webhook verification all convert with this module, so they agree to the sat.
import { z } from "zod";
import { CURRENCIES, type Currency, type Price } from "./money";
import {
  quoteSchema,
  signersInUse,
  verifyQuote,
  type RateSigner,
  type RateSymbol,
  type SignedQuote,
} from "./quote";

export type Rate = { fixedAt: number; quotes: SignedQuote[] };

/** How old a quote may be at `fixedAt`, and how far ahead of it (the oracle's clock). */
const MAX_QUOTE_AGE_SEC = 120;
const MAX_QUOTE_LEAD_SEC = 30;

const E18 = BigInt("1000000000000000000");

const SYMBOLS: Record<Currency, readonly RateSymbol[]> = {
  USD: ["BTC/USD"],
  EUR: ["BTC/USD", "EUR/USD"],
};

export const symbolsOf = (currency: Currency): RateSymbol[] => [...SYMBOLS[currency]];

export const rateSchema: z.ZodType<Rate> = z.object({
  fixedAt: z.number().int().nonnegative(),
  quotes: z.array(quoteSchema).min(1).max(2),
});

/** Prices with 18 decimals, in dollars: of one bitcoin and of one unit of the currency. */
export type VerifiedRate = { btcUsd: bigint; eurUsd: bigint; fixedAt: number };

/**
 * The rate's prices, or null unless it holds exactly the quotes `currency` needs, each signed, alive
 * and recent enough at `fixedAt`. Takes anything, and never throws. `fixedAt` itself is the sender's
 * word: the caller checks it against its own clock.
 */
export function verifyRate(
  rate: unknown,
  currency: Currency,
  signers: readonly RateSigner[] = signersInUse()
): VerifiedRate | null {
  const parsed = rateSchema.safeParse(rate);
  // Not `SYMBOLS[currency]` alone: that follows the prototype chain ("constructor").
  if (!parsed.success || !CURRENCIES.includes(currency)) return null;
  const wanted = SYMBOLS[currency];
  const { fixedAt, quotes } = parsed.data;
  if (quotes.length !== wanted.length) return null;

  const prices = new Map<RateSymbol, bigint>();
  for (const quote of quotes) {
    const age = fixedAt - quote.timestamp;
    if (age > MAX_QUOTE_AGE_SEC || age < -MAX_QUOTE_LEAD_SEC || fixedAt >= quote.expiry)
      return null;
    if (!wanted.includes(quote.symbol) || !verifyQuote(quote, fixedAt, signers)) return null;
    prices.set(quote.symbol, BigInt(quote.price));
  }
  // A repeated symbol leaves the map short of the other one.
  if (prices.size !== wanted.length) return null;

  return {
    btcUsd: prices.get("BTC/USD")!,
    eurUsd: prices.get("EUR/USD") ?? E18,
    fixedAt,
  };
}

function toSafeNumber(value: bigint): number {
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError("Amount out of range");
  return Number(value);
}

/** `numerator / denominator`, half up; both non-negative. */
const divideHalfUp = (numerator: bigint, denominator: bigint) =>
  (BigInt(2) * numerator + denominator) / (BigInt(2) * denominator);

/** Rounded up to the sat: 10^8 sats per bitcoin over 100 cents per unit is the 10^6. */
export function satsForPrice(price: Price, rate: VerifiedRate): number {
  const numerator = BigInt(price.value) * BigInt(1_000_000) * rate.eurUsd;
  return toSafeNumber((numerator + rate.btcUsd - BigInt(1)) / rate.btcUsd);
}

/** What one bitcoin costs in the currency, for display only. */
export function bitcoinPrice(currency: Currency, rate: VerifiedRate): Price {
  const unit = currency === "EUR" ? rate.eurUsd : E18;
  return { currency, value: toSafeNumber(divideHalfUp(rate.btcUsd * BigInt(100), unit)) };
}

/** What `sats` are worth at `rate`, to the nearest cent: {@link satsForPrice} the other way round. */
export function valueAtRate(sats: number, currency: Currency, rate: VerifiedRate): Price {
  if (sats < 0) throw new RangeError("Amount out of range");
  const value = divideHalfUp(BigInt(sats) * rate.btcUsd, BigInt(1_000_000) * rate.eurUsd);
  return { currency, value: toSafeNumber(value) };
}

/** The sats of `value` cents out of a payment of `whole`, at that payment's rate. */
export function satsForPart(value: number, whole: { price: Price; amount: number }): number {
  return toSafeNumber(
    divideHalfUp(BigInt(value) * BigInt(whole.amount), BigInt(whole.price.value))
  );
}

/** The cents of `sats` out of a payment of `whole`, at that payment's rate. */
export function valueOfSats(sats: number, whole: { price: Price; amount: number }): number {
  return toSafeNumber(divideHalfUp(BigInt(sats) * BigInt(whole.price.value), BigInt(whole.amount)));
}
