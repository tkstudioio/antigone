import { describe, expect, it } from "vitest";
import { formatPrice } from "./format";

describe("formatPrice", () => {
  it("formats satoshi with thousands separators and a sats suffix", () => {
    expect(formatPrice(1234)).toBe("1,234 sats");
    expect(formatPrice(0)).toBe("0 sats");
    expect(formatPrice(2_100_000)).toBe("2,100,000 sats");
  });
});
