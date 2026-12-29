import { describe, expect, it } from "vitest";

import fixtures from "./__fixtures__/dia-quotes.json";
import { currentRate, rateText, roundEstimate } from "./current";
import type { SignedQuote } from "./quote";

const quotes = fixtures as SignedQuote[];
const btc = quotes.find((q) => q.symbol === "BTC/USD")!;
const eur = quotes.find((q) => q.symbol === "EUR/USD")!;
const now = Math.max(btc.timestamp, eur.timestamp);

describe("currentRate", () => {
  it("takes the quotes its currency needs and verifies them", () => {
    expect(currentRate("USD", [eur, btc], now)?.btcUsd).toBe(BigInt(btc.price));
    expect(currentRate("EUR", [eur, btc], now)?.eurUsd).toBe(BigInt(eur.price));
  });
  it("is null without a quote, with a forged one and with an old one", () => {
    expect(currentRate("EUR", [btc], now)).toBeNull();
    expect(currentRate("USD", [{ ...btc, price: "1" }], now)).toBeNull();
    expect(currentRate("USD", [btc], btc.timestamp + 121)).toBeNull();
    expect(currentRate("USD", [btc], btc.timestamp + 120)).not.toBeNull();
    expect(currentRate("USD", "garbage", now)).toBeNull();
    expect(currentRate("USD", [null], now)).toBeNull();
  });
});

describe("roundEstimate", () => {
  it.each([
    [1, 1],
    [999, 999],
    [1_004, 1_000],
    [1_005, 1_010],
    [110_805, 111_000],
    [110_449, 110_000],
    [999_500, 1_000_000],
  ])("%i sats is about %i", (sats, about) => {
    expect(roundEstimate(sats)).toBe(about);
  });
});

describe("rateText", () => {
  it("says what one bitcoin costs", () => {
    const E18 = BigInt("1000000000000000000");
    const rate = { btcUsd: BigInt("4514102") * (E18 / BigInt(100)), eurUsd: E18, fixedAt: 0 };
    expect(rateText("EUR", rate)).toBe("1 BTC = €45,141.02");
    expect(rateText("USD", rate)).toBe("1 BTC = $45,141.02");
  });
  it("never throws", () => {
    const rate = { btcUsd: BigInt("1" + "0".repeat(40)), eurUsd: BigInt(1), fixedAt: 0 };
    expect(rateText("EUR", rate)).toBeNull();
  });
});
