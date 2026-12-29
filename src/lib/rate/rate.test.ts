import { secp256k1 } from "@noble/curves/secp256k1.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { describe, expect, it } from "vitest";
import fixtures from "./__fixtures__/dia-quotes.json";
import { quoteDigest, type RateSymbol, type SignedQuote } from "./quote";
import {
  bitcoinPrice,
  rateSchema,
  satsForPart,
  satsForPrice,
  symbolsOf,
  valueOfSats,
  verifyRate,
  type VerifiedRate,
} from "./rate";

const E18 = BigInt("1000000000000000000");
const quotes = fixtures as SignedQuote[];
const [btc] = quotes.filter((q) => q.symbol === "BTC/USD");
const [eur] = quotes.filter((q) => q.symbol === "EUR/USD");
const fixedAt = Math.max(btc.timestamp, eur.timestamp);

const testKey = secp256k1.utils.randomSecretKey();
const signers = [{ pubkey: bytesToHex(secp256k1.getPublicKey(testKey)) }];
function signed(symbol: RateSymbol, timestamp: number, expiry = timestamp + 3600): SignedQuote {
  const quote = {
    symbol,
    price: String(BigInt(2) * E18),
    timestamp,
    nonce: "1",
    expiry,
    signature: "",
  };
  return {
    ...quote,
    signature: bytesToHex(secp256k1.sign(quoteDigest(quote), testKey, { prehash: false })),
  };
}

describe("verifyRate", () => {
  it("reads real quotes, with one dollar per dollar for USD", () => {
    expect(verifyRate({ fixedAt, quotes: [btc] }, "USD")).toEqual({
      btcUsd: BigInt(btc.price),
      eurUsd: E18,
      fixedAt,
    });
    expect(verifyRate({ fixedAt, quotes: [eur, btc] }, "EUR")).toEqual({
      btcUsd: BigInt(btc.price),
      eurUsd: BigInt(eur.price),
      fixedAt,
    });
  });

  it.each([
    [120, true],
    [121, false],
    [-30, true],
    [-31, false],
  ])("a quote %i s older than fixedAt: %s", (age, ok) => {
    const rate = { fixedAt: btc.timestamp + age, quotes: [btc] };
    expect(verifyRate(rate, "USD") !== null).toBe(ok);
  });

  it("checks the age of every quote", () => {
    const rate = {
      fixedAt: 1_000,
      quotes: [signed("BTC/USD", 1_000), signed("EUR/USD", 879)],
    };
    expect(verifyRate(rate, "EUR", signers)).toBeNull();
  });

  it("refuses a quote that had expired when the price was fixed", () => {
    const at = (expiry: number) => ({ fixedAt: 1_000, quotes: [signed("BTC/USD", 950, expiry)] });
    expect(verifyRate(at(1_001), "USD", signers)).not.toBeNull();
    expect(verifyRate(at(1_000), "USD", signers)).toBeNull();
  });

  it("refuses a signer retired by fixedAt, even for an earlier quote", () => {
    const rate = { fixedAt: 1_000, quotes: [signed("BTC/USD", 950)] };
    const retired = (validUntil: number) => [{ ...signers[0], validUntil }];
    expect(verifyRate(rate, "USD", retired(1_001))).not.toBeNull();
    expect(verifyRate(rate, "USD", retired(1_000))).toBeNull();
  });

  it("wants exactly the symbols of the currency, once each", () => {
    expect(symbolsOf("USD")).toEqual(["BTC/USD"]);
    expect(symbolsOf("EUR")).toEqual(["BTC/USD", "EUR/USD"]);
    for (const [wrong, currency] of [
      [[], "USD"],
      [[eur], "USD"],
      [[btc, eur], "USD"],
      [[btc], "EUR"],
      [[eur], "EUR"],
      [[btc, btc], "EUR"],
      [[btc, eur, eur], "EUR"],
    ] as const) {
      expect(verifyRate({ fixedAt, quotes: wrong }, currency)).toBeNull();
    }
  });

  it("refuses a rate with one forged quote", () => {
    const forged = { ...eur, price: "1" };
    expect(verifyRate({ fixedAt, quotes: [btc, forged] }, "EUR")).toBeNull();
  });

  it.each<[string, unknown]>([
    ["undefined", undefined],
    ["a string", "rate"],
    ["no quotes", { fixedAt }],
    ["no fixedAt", { quotes: [btc] }],
    ["a fixedAt string", { fixedAt: String(fixedAt), quotes: [btc] }],
    ["a null quote", { fixedAt, quotes: [null] }],
    ["a price that is no integer", { fixedAt, quotes: [{ ...btc, price: "x" }] }],
  ])("answers null, without throwing, for %s", (_name, bad) => {
    expect(verifyRate(bad, "USD")).toBeNull();
    expect(rateSchema.safeParse(bad).success).toBe(false);
  });

  it.each(["GBP", "constructor", "toString", "__proto__"])(
    "answers null for the currency %s",
    (currency) => {
      expect(verifyRate({ fixedAt, quotes: [btc] }, currency as "USD")).toBeNull();
    }
  );
  it("answers null without any quote for an unknown currency", () => {
    expect(verifyRate({ fixedAt, quotes: [btc] }, undefined as unknown as "USD")).toBeNull();
  });
});

describe("conversion", () => {
  const usd: VerifiedRate = { btcUsd: BigInt(50_000) * E18, eurUsd: E18, fixedAt };
  const eurRate: VerifiedRate = { ...usd, eurUsd: (BigInt(11) * E18) / BigInt(10) };

  it("turns a price into sats, rounded up", () => {
    expect(satsForPrice({ currency: "USD", value: 5000 }, usd)).toBe(100_000);
    expect(satsForPrice({ currency: "EUR", value: 5000 }, eurRate)).toBe(110_000);
    expect(
      satsForPrice({ currency: "USD", value: 1000 }, { ...usd, btcUsd: BigInt(60_000) * E18 })
    ).toBe(16_667);
  });

  it("refuses to answer beyond the safe integers", () => {
    expect(() =>
      satsForPrice({ currency: "USD", value: 10_000_000 }, { ...usd, btcUsd: BigInt(1) })
    ).toThrow(RangeError);
  });

  it("prices one bitcoin in the currency", () => {
    expect(bitcoinPrice("USD", usd)).toEqual({ currency: "USD", value: 5_000_000 });
    expect(bitcoinPrice("EUR", eurRate)).toEqual({ currency: "EUR", value: 4_545_455 });
  });

  const whole = { price: { currency: "EUR", value: 5000 }, amount: 110_765 } as const;

  it("shares the sats of a payment in proportion to the price, rounding half up", () => {
    expect(satsForPart(5000, whole)).toBe(110_765);
    expect(satsForPart(2000, whole)).toBe(44_306);
    expect(satsForPart(1, { price: { currency: "EUR", value: 2 }, amount: 3 })).toBe(2);
  });

  it("values sats at the payment's rate, rounding half up", () => {
    expect(valueOfSats(110_765, whole)).toBe(5000);
    expect(valueOfSats(44_306, whole)).toBe(2000);
    expect(valueOfSats(1, { price: { currency: "EUR", value: 3 }, amount: 2 })).toBe(2);
  });
});
