import { describe, expect, it } from "vitest";
import { formatPrice, satsToBtc } from "./utils";

describe("satsToBtc", () => {
  it("writes integer sats as an exact BTC decimal, without floats", () => {
    expect(satsToBtc(100_000)).toBe("0.001");
    expect(satsToBtc(1)).toBe("0.00000001");
    expect(satsToBtc(2_100_000_000_000_000)).toBe("21000000");
    expect(satsToBtc(123_456_789)).toBe("1.23456789");
    expect(satsToBtc(0)).toBe("0");
  });
});

describe("formatPrice", () => {
  it("formats satoshi with thousands separators and a sats suffix", () => {
    expect(formatPrice(1234)).toBe("1,234 sats");
    expect(formatPrice(0)).toBe("0 sats");
    expect(formatPrice(2_100_000)).toBe("2,100,000 sats");
  });
});
