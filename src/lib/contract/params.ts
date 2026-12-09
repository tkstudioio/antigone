import { CONTRACT_DUST, RENEWALS, computeFee, computeMaxRenewFee } from "./fee";

/** The thirteen constructor parameters of the payment contract, in constructor order. */
export type PaymentParams = {
  /** Sats the buyer pays. */
  amount: number;
  /** Sats the gateway owner earns, out of the merchant's amount. */
  fee: number;
  /** 33-byte compressed hex; the contract uses the x-only part. */
  merchantPk: string;
  buyerPk: string;
  arbiterPk: string;
  /** 34-byte pkScript hex (`5120…`), as `addressToScript` returns. */
  merchantScript: string;
  buyerRefundScript: string;
  feeScript: string;
  /** Unix seconds: `dispute` before it, `claim` after it. */
  claimAt: number;
  /** Unix seconds: the arbiter's deadline. */
  arbitrateBy: number;
  /** Seconds before the coin's batch expiry from which `renew` is allowed. */
  renewalWindow: number;
  /** Sats one renewal may take out of the coin. */
  maxRenewFee: number;
  /** 32-byte hex, see `computePaymentRef`. */
  paymentRef: string;
};

export type ParamLimits = {
  /** The operator's dust limit, sats. */
  dust: number;
  /** How long a batch lives, seconds (7 days on mutinynet). */
  batchLifetimeSec: number;
};

/**
 * How long a batch lives on the operator, seconds (7 days on mutinynet, spike findings). The
 * renewal window must fit inside it. The operator does not report it, so it is a constant here.
 */
export const BATCH_LIFETIME_SEC = 7 * 86_400;

const KEY = /^0[23][0-9a-f]{64}$/;
const SCRIPT = /^5120[0-9a-f]{64}$/;
const BYTES32 = /^[0-9a-f]{64}$/;

function isSats(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

/**
 * The names of the rules `params` breaks (empty = fine). The contract does not bound its own
 * parameters, so whoever builds them (the server) and whoever trusts them (the buyer's browser)
 * must run this.
 */
export function validatePaymentParams(params: PaymentParams, limits: ParamLimits): string[] {
  const bad: string[] = [];
  const check = (name: string, ok: boolean) => ok || bad.push(name);

  check("amount", isSats(params.amount) && params.amount > 0);
  check("fee", isSats(params.fee) && params.fee >= limits.dust);
  check("claimAt", isSats(params.claimAt) && params.claimAt > 0);
  check("arbitrateBy", isSats(params.arbitrateBy));
  check("merchantPk", KEY.test(params.merchantPk));
  check("buyerPk", KEY.test(params.buyerPk));
  check("arbiterPk", KEY.test(params.arbiterPk));
  check("merchantScript", SCRIPT.test(params.merchantScript));
  check("buyerRefundScript", SCRIPT.test(params.buyerRefundScript));
  check("feeScript", SCRIPT.test(params.feeScript));
  check("paymentRef", BYTES32.test(params.paymentRef));

  const amountsOk = isSats(params.amount) && isSats(params.fee) && isSats(params.maxRenewFee);
  check(
    "maxRenewFee",
    isSats(params.maxRenewFee) &&
      (!isSats(params.amount) || params.maxRenewFee <= computeMaxRenewFee(params.amount))
  );
  // A coin that renewals shrank to the bottom of the funded band must still pay the merchant a
  // viable output. Same rule as `assertPayable` when maxRenewFee is 0.
  check(
    "amountNet",
    !amountsOk ||
      BigInt(params.amount) - BigInt(RENEWALS) * BigInt(params.maxRenewFee) - BigInt(params.fee) >=
        BigInt(limits.dust)
  );
  check(
    "renewalWindow",
    Number.isSafeInteger(params.renewalWindow) &&
      params.renewalWindow > 0 &&
      params.renewalWindow < limits.batchLifetimeSec
  );
  check("claimAt", params.claimAt < params.arbitrateBy);
  // The contract hard-codes DUST = 330 (surplus fold, arbitration legs): an operator refusing
  // outputs of that size would refuse spends the contract requires.
  check("operatorDust", isSats(limits.dust) && limits.dust <= CONTRACT_DUST);
  return [...new Set(bad)];
}

/** What a payment is created from; the fee and the renewal cap are computed. */
export type PaymentParamsInput = Omit<PaymentParams, "fee" | "maxRenewFee"> & {
  /** The gateway's fee percentage in basis points. */
  feeBps: number;
};

/** Computes the fee and the renewal cap, validates, and throws naming every rule broken. */
export function buildPaymentParams(input: PaymentParamsInput, limits: ParamLimits): PaymentParams {
  const { feeBps, ...rest } = input;
  const params: PaymentParams = {
    ...rest,
    fee: computeFee(input.amount, feeBps, limits.dust),
    maxRenewFee: computeMaxRenewFee(input.amount),
  };
  const violations = validatePaymentParams(params, limits);
  if (violations.length > 0) {
    throw new Error(`invalid payment parameters: ${violations.join(", ")}`);
  }
  return params;
}
