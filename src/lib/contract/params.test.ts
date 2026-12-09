import { describe, expect, it } from "vitest";
import { LIMITS, PAYMENT_PARAMS } from "./fixtures";
import { buildPaymentParams, validatePaymentParams, type PaymentParams } from "./params";

const violations = (patch: Partial<PaymentParams>) =>
  validatePaymentParams({ ...PAYMENT_PARAMS, ...patch }, LIMITS);

describe("validatePaymentParams", () => {
  it("accepts a good parameter set", () => {
    expect(validatePaymentParams(PAYMENT_PARAMS, LIMITS)).toEqual([]);
  });

  it("requires the merchant to net at least dust after the renewal budget and the fee", () => {
    // fee 1000 + 4 × 2 renewal fees = 1008 off the amount.
    expect(violations({ amount: 1008 + 329, maxRenewFee: 2 })).toEqual(["amountNet"]);
    expect(violations({ amount: 1008 + 330, maxRenewFee: 2 })).toEqual([]);
  });

  it("caps maxRenewFee at 0.2 % of the amount, rounded up", () => {
    expect(violations({ maxRenewFee: 200 })).toEqual([]);
    expect(violations({ maxRenewFee: 201 })).toEqual(["maxRenewFee"]);
    expect(violations({ maxRenewFee: -1 })).toContain("maxRenewFee");
  });

  it("keeps the renewal window inside the batch lifetime", () => {
    expect(violations({ renewalWindow: 0 })).toEqual(["renewalWindow"]);
    expect(violations({ renewalWindow: LIMITS.batchLifetimeSec })).toEqual(["renewalWindow"]);
    expect(violations({ renewalWindow: LIMITS.batchLifetimeSec - 1 })).toEqual([]);
  });

  it("refuses an operator whose dust is above the contract's DUST (330)", () => {
    expect(validatePaymentParams(PAYMENT_PARAMS, { ...LIMITS, dust: 330 })).toEqual([]);
    expect(validatePaymentParams(PAYMENT_PARAMS, { ...LIMITS, dust: 331 })).toContain(
      "operatorDust"
    );
  });

  it("puts claimAt before arbitrateBy", () => {
    expect(violations({ claimAt: PAYMENT_PARAMS.arbitrateBy })).toEqual(["claimAt"]);
    expect(violations({ claimAt: PAYMENT_PARAMS.arbitrateBy - 1 })).toEqual([]);
  });

  it("keeps the fee at or above dust", () => {
    expect(violations({ fee: 329 })).toEqual(["fee"]);
  });

  it("checks key, script and reference formats", () => {
    expect(violations({ merchantPk: "04" + "11".repeat(32) })).toEqual(["merchantPk"]);
    expect(violations({ buyerPk: "02" + "11".repeat(31) })).toEqual(["buyerPk"]);
    expect(violations({ arbiterPk: "" })).toEqual(["arbiterPk"]);
    expect(violations({ merchantScript: "0014" + "11".repeat(20) })).toEqual(["merchantScript"]);
    expect(violations({ buyerRefundScript: "5120" + "11".repeat(31) })).toEqual([
      "buyerRefundScript",
    ]);
    expect(violations({ feeScript: "5120" + "GG".repeat(32) })).toEqual(["feeScript"]);
    expect(violations({ paymentRef: "ab" })).toEqual(["paymentRef"]);
  });

  it("rejects non-integer or unsafe numbers", () => {
    expect(violations({ amount: 1000.5 })).toContain("amount");
    expect(violations({ amount: Number.MAX_SAFE_INTEGER + 1 })).toContain("amount");
    expect(violations({ claimAt: 1.5 })).toContain("claimAt");
  });
});

describe("buildPaymentParams", () => {
  const input = {
    amount: 100_000,
    feeBps: 100,
    merchantPk: PAYMENT_PARAMS.merchantPk,
    buyerPk: PAYMENT_PARAMS.buyerPk,
    arbiterPk: PAYMENT_PARAMS.arbiterPk,
    merchantScript: PAYMENT_PARAMS.merchantScript,
    buyerRefundScript: PAYMENT_PARAMS.buyerRefundScript,
    feeScript: PAYMENT_PARAMS.feeScript,
    claimAt: PAYMENT_PARAMS.claimAt,
    arbitrateBy: PAYMENT_PARAMS.arbitrateBy,
    renewalWindow: 86_400,
    paymentRef: PAYMENT_PARAMS.paymentRef,
  };

  it("computes the fee and the renewal cap", () => {
    expect(buildPaymentParams(input, LIMITS)).toEqual(PAYMENT_PARAMS);
    expect(buildPaymentParams({ ...input, amount: 10_000 }, LIMITS)).toMatchObject({
      fee: 330,
      maxRenewFee: 20,
    });
  });

  it("throws on a violated rule, naming it", () => {
    expect(() => buildPaymentParams({ ...input, amount: 500 }, LIMITS)).toThrow(/amountNet/);
    expect(() => buildPaymentParams({ ...input, renewalWindow: 0 }, LIMITS)).toThrow(
      /renewalWindow/
    );
  });
});
