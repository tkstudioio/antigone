import { describe, expect, it } from "vitest";
import {
  AmountTooSmallError,
  assertPayable,
  computeFee,
  computeMaxRenewFee,
  isPayableAmount,
  minimumPayableAmount,
} from "./fee";

describe("minimumPayableAmount", () => {
  it("is the smallest amount whose net after the fee and 4 renewal budgets is at least dust", () => {
    const min = minimumPayableAmount(250, 330);
    expect(isPayableAmount(min, 250, 330)).toBe(true);
    expect(isPayableAmount(min - 1, 250, 330)).toBe(false);
    expect(min).toBeGreaterThan(2 * 330);
  });

  it("rejects the borderline amount that assertPayable alone would accept", () => {
    const amount = 660; // fee 330 -> net 330 = dust, but 4 renewal budgets (8 sats) are missing
    expect(() => assertPayable(amount, computeFee(amount, 250, 330), 330)).not.toThrow();
    expect(isPayableAmount(amount, 250, 330)).toBe(false);
  });
});

describe("computeFee", () => {
  it("takes the percentage of the amount", () => {
    expect(computeFee(100_000, 100, 330)).toBe(1000);
  });

  it("never goes below dust", () => {
    expect(computeFee(10_000, 100, 330)).toBe(330);
    expect(computeFee(1, 1, 330)).toBe(330);
  });

  it("rounds the percentage up", () => {
    expect(computeFee(100_001, 100, 330)).toBe(1001);
  });

  it("stays exact at the largest supply", () => {
    // 21e14 sats × 150 bps = 3.15e17 exactly: beyond 2^53, so a float product would be off.
    expect(computeFee(2_100_000_000_000_000, 150, 330)).toBe(31_500_000_000_000);
    expect(computeFee(2_100_000_000_000_001, 150, 330)).toBe(31_500_000_000_001);
  });

  it("rejects amounts and rates that are not integers", () => {
    expect(() => computeFee(1.5, 100, 330)).toThrow();
    expect(() => computeFee(1000, -1, 330)).toThrow();
    expect(() => computeFee(1000, 10_001, 330)).toThrow();
  });
});

describe("computeMaxRenewFee", () => {
  it("is 0.2 % of the amount, rounded up", () => {
    expect(computeMaxRenewFee(100_000)).toBe(200);
    expect(computeMaxRenewFee(100_001)).toBe(201);
    expect(computeMaxRenewFee(1)).toBe(1);
    expect(computeMaxRenewFee(2_100_000_000_000_000)).toBe(4_200_000_000_000);
  });
});

describe("assertPayable", () => {
  it("throws when the merchant would get less than dust", () => {
    expect(() => assertPayable(500, 330, 330)).toThrow(AmountTooSmallError);
    expect(() => assertPayable(659, 330, 330)).toThrow(AmountTooSmallError);
  });

  it("passes at exactly dust", () => {
    expect(() => assertPayable(660, 330, 330)).not.toThrow();
  });
});
