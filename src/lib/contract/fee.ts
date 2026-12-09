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

/** Renewals the contract tolerates before a coin counts as underfunded (`RENEWALS` in the .ark). */
export const RENEWALS = 4;

/**
 * The contracts' own dust constant (`DUST` in both `.ark` files): the surplus fold and the
 * arbitration leg rules use it, not the operator's dust. An operator whose dust is above it is
 * refused (`operatorDust` in `validatePaymentParams`).
 */
export const CONTRACT_DUST = 330;

/**
 * The creation-time form of the contract's own rule (`amountNet` in `validatePaymentParams`):
 * after the fee and `RENEWALS` renewal budgets the merchant must still get at least dust.
 */
export function isPayableAmount(amount: number, feeBps: number, dust: number): boolean {
  const fee = computeFee(amount, feeBps, dust);
  const renewals = BigInt(RENEWALS) * BigInt(computeMaxRenewFee(amount));
  return BigInt(amount) - BigInt(fee) - renewals >= BigInt(dust);
}

/**
 * The smallest amount for which {@link isPayableAmount} holds (a linear scan: it is a few
 * hundred). The predicate is not monotonic, so a few slightly larger amounts may still fail.
 */
export function minimumPayableAmount(feeBps: number, dust: number): number {
  for (let amount = Math.max(1, dust); amount <= dust * 1000; amount++) {
    if (isPayableAmount(amount, feeBps, dust)) return amount;
  }
  throw new RangeError("no payable amount for this fee and dust");
}
