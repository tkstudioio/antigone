import { describe, expect, it } from "vitest";
import { moneyInputText, readPicks, typedRefundSats } from "@/lib/partial-refund";
import { computeVerdictSplit } from "@/lib/verdict";

const whole = { price: { currency: "EUR" as const, value: 5_000 }, amount: 110_765 };
const LINES = [
  { name: "Coffee", unitPrice: 1_000, quantity: 2 },
  { name: "Cake", unitPrice: 3_000, quantity: 1 },
];

describe("typedRefundSats", () => {
  it("turns an amount in the currency into the payment's sats", () => {
    const sats = typedRefundSats("20.00", whole);
    expect(sats).toBe(44_306);
    expect(typedRefundSats("20,00", whole)).toBe(44_306);
    const split = computeVerdictSplit({
      value: 110_765,
      fee: 1_108,
      dust: 330,
      buyerAmount: sats,
      amount: 110_765,
    });
    expect(split).toMatchObject({ buyer: 44_306, merchant: 65_351, fee: 1_108 });
  });

  it("points to Everything for every cent of the price, or more", () => {
    for (const text of ["50", "50.00", "50.01"]) {
      expect(() => typedRefundSats(text, whole), text).toThrow(/choose Everything/);
    }
  });

  it("refuses nothing, and what is no amount", () => {
    expect(() => typedRefundSats("0.00", whole)).toThrow(/above 0/);
    for (const text of ["", "1,000.00", "1.234", "-1", "abc"]) {
      expect(() => typedRefundSats(text, whole), text).toThrow(RangeError);
    }
  });

  it("is a whole number of sats without a rate", () => {
    expect(typedRefundSats("20000", null)).toBe(20_000);
    expect(() => typedRefundSats("20.00", null)).toThrow("Enter a whole number of sats");
  });
});

describe("readPicks", () => {
  it("reads lines in cents on a priced payment: empty or 0 is none", () => {
    expect(readPicks(LINES, { 0: "0", 1: "" }, true)).toEqual({
      refunds: [],
      valid: true,
      total: 0,
    });
    expect(readPicks(LINES, { 0: "19,99", 1: "30" }, true)).toEqual({
      refunds: [
        { index: 0, value: 1_999 },
        { index: 1, value: 3_000 },
      ],
      valid: true,
      total: 4_999,
    });
    expect(readPicks(LINES, { 0: "20.01" }, true).valid).toBe(false);
  });

  it("reads sats as before", () => {
    expect(readPicks(LINES, { 0: "500" }, false).refunds).toEqual([{ index: 0, amount: 500 }]);
    for (const text of ["0", "1.5", "2001"]) {
      expect(readPicks(LINES, { 0: text }, false).valid, text).toBe(false);
    }
  });

  it("writes cents as the field reads them", () => {
    expect([moneyInputText(2_000), moneyInputText(5), moneyInputText(123_450)]).toEqual([
      "20.00",
      "0.05",
      "1234.50",
    ]);
  });
});
