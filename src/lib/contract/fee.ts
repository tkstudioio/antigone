// Fee arithmetic. Sats are integers; products run in bigint so a large amount never loses
// precision to a float. Shared by the server and the buyer's browser.

const BPS = BigInt(10_000);
/** Renewal budget cap: 0.2 % of the amount (the operator's intent fee), in basis points. */
const RENEW_FEE_BPS = BigInt(20);

export class AmountTooSmallError extends Error {
  constructor(amount: number, fee: number, dust: number) {
    super(`amount ${amount} leaves ${amount - fee} sats after the ${fee} sat fee; minimum ${dust}`);
    this.name = "AmountTooSmallError";
  }
}

function sats(value: number, name: string): bigint {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative integer, got ${value}`);
  }
  return BigInt(value);
}

function ceilDiv(numerator: bigint, denominator: bigint): bigint {
  return (numerator + denominator - BigInt(1)) / denominator;
}

/** `max(dust, ceil(amount × feeBps / 10000))`. */
export function computeFee(amount: number, feeBps: number, dust: number): number {
  const bps = sats(feeBps, "feeBps");
  if (bps > BPS) throw new RangeError(`feeBps must be at most 10000, got ${feeBps}`);
  const percentage = ceilDiv(sats(amount, "amount") * bps, BPS);
  const floor = sats(dust, "dust");
  return Number(percentage > floor ? percentage : floor);
}

/**
 * `ceil(amount × 0.2 %)`: the most one renewal may take out of the coin. Rounded up because the
 * operator rounds its own fee up; a cap rounded down would fail every renewal.
 */
export function computeMaxRenewFee(amount: number): number {
  return Number(ceilDiv(sats(amount, "amount") * RENEW_FEE_BPS, BPS));
}

/** Throws {@link AmountTooSmallError} when the merchant's share would be below dust. */
export function assertPayable(amount: number, fee: number, dust: number): void {
  if (BigInt(amount) - BigInt(fee) < BigInt(dust)) throw new AmountTooSmallError(amount, fee, dust);
}
