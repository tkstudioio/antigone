import { describe, expect, it } from "vitest";
import { CURRENCIES, MAX_PRICE_VALUE, MIN_PRICE_VALUE, formatMoney, parseMoney } from "./money";

describe("money", () => {
  it("has the two currencies and the price bounds", () => {
    expect(CURRENCIES).toEqual(["USD", "EUR"]);
    expect(MIN_PRICE_VALUE).toBe(100);
    expect(MAX_PRICE_VALUE).toBe(10_000_000);
  });

  it("formats cents in en-US", () => {
    expect(formatMoney({ currency: "EUR", value: 5000 })).toBe("€50.00");
    expect(formatMoney({ currency: "USD", value: 123_450 })).toBe("$1,234.50");
    expect(formatMoney({ currency: "USD", value: 5 })).toBe("$0.05");
    expect(formatMoney({ currency: "USD", value: MAX_PRICE_VALUE })).toBe("$100,000.00");
    // Every digit of the largest safe integer survives: no floating point on the way.
    expect(formatMoney({ currency: "USD", value: Number.MAX_SAFE_INTEGER })).toBe(
      "$90,071,992,547,409.91"
    );
  });

  it("reads a typed amount into cents, with a comma or a dot", () => {
    expect(parseMoney("12,50")).toBe(1250);
    expect(parseMoney("12.5")).toBe(1250);
    expect(parseMoney(" 7 ")).toBe(700);
    expect(parseMoney("0,07")).toBe(7);
    expect(parseMoney("0.29")).toBe(29);
    expect(parseMoney("90071992547409.91")).toBe(Number.MAX_SAFE_INTEGER);
  });

  it.each(["1,234", "1.234,50", "-1", "", "1e3", "12,", ",5", "1 2", "90071992547409.92"])(
    "refuses %j",
    (bad) => {
      expect(parseMoney(bad)).toBeNull();
    }
  );
});
