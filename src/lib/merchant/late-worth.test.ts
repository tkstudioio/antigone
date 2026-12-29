import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { latePaymentWorth } from "@/lib/merchant/late-worth";
import { TEST_RATE_PUBKEY, testQuote } from "@/test/dia-oracle";

const AT = 1_800_000_000;
const PRICE = { currency: "EUR", value: 5_000 } as const;
// BTC 50,000 USD and EUR 1.10 USD: 100,000 sats are €45.45.
const rate = (fixedAt = AT) => ({
  fixedAt,
  quotes: [testQuote("BTC/USD", fixedAt), testQuote("EUR/USD", fixedAt)],
});

describe("latePaymentWorth", () => {
  beforeEach(() => vi.stubEnv("NEXT_PUBLIC_TEST_RATE_SIGNER", TEST_RATE_PUBKEY));
  afterEach(() => vi.unstubAllEnvs());

  const input = { lateRate: rate(), price: PRICE, sats: 100_000, arrivedMs: AT * 1000 };

  it("values the sats at the late rate, dated by the rate", () => {
    expect(latePaymentWorth(input)).toEqual({
      price: { currency: "EUR", value: 4_545 },
      atMs: AT * 1000,
    });
  });

  it("shows nothing without a rate, a price or sats", () => {
    for (const missing of [{ lateRate: null }, { price: null }, { sats: null }]) {
      expect(latePaymentWorth({ ...input, ...missing })).toBeNull();
    }
  });

  it("shows nothing for a forged rate, or one of another currency", () => {
    const forged = rate();
    forged.quotes[0] = { ...forged.quotes[0], price: "1" };
    expect(latePaymentWorth({ ...input, lateRate: forged })).toBeNull();
    expect(latePaymentWorth({ ...input, price: { currency: "USD", value: 5_000 } })).toBeNull();
  });

  it("shows nothing for a rate read before the money arrived, give or take the clocks", () => {
    const arrivedAt = (sec: number) => latePaymentWorth({ ...input, arrivedMs: sec * 1000 });
    expect(arrivedAt(AT + 299)).not.toBeNull();
    expect(arrivedAt(AT + 301)).toBeNull();
  });

  it("shows nothing while the arrival is not known", () => {
    expect(latePaymentWorth({ ...input, arrivedMs: null })).toBeNull();
  });

  it("shows nothing for a rate dated more than a day after the money arrived", () => {
    const arrivedAgo = (sec: number) =>
      latePaymentWorth({ ...input, arrivedMs: (AT - sec) * 1000 });
    expect(arrivedAgo(24 * 60 * 60)).not.toBeNull();
    expect(arrivedAgo(24 * 60 * 60 + 1)).toBeNull();
  });

  it("shows nothing for a value beyond the safe integers", () => {
    expect(latePaymentWorth({ ...input, sats: -1 })).toBeNull();
    expect(latePaymentWorth({ ...input, sats: 1.5 })).toBeNull();
  });
});
