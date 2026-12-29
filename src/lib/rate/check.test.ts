import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TEST_RATE_PUBKEY, testQuote } from "@/test/dia-oracle";
import { checkBuyerRate, checkRate } from "./check";
import type { Price } from "./money";

const DAY = 86_400;
const fixedAt = 1_800_000_000;
/** One bitcoin is $50,000 at the test oracle: $50.00 are 100,000 sats. */
const price: Price = { currency: "USD", value: 5000 };
const rate = { fixedAt, quotes: [testQuote("BTC/USD", fixedAt)] };
const params = { amount: 100_000, claimAt: fixedAt + 7 * DAY };

const check = (o: Partial<Parameters<typeof checkRate>[0]> = {}) =>
  checkRate({ price, rate, params, registeredAtSec: fixedAt, ...o });
const bad = (reason: "signature" | "conversion" | "time") => ({ status: "bad", reason });

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_TEST_RATE_SIGNER", TEST_RATE_PUBKEY);
  vi.stubEnv("NEXT_PUBLIC_ALLOW_TEST_TIMING", "");
});
afterEach(() => vi.unstubAllEnvs());

describe("checkRate", () => {
  it("accepts a signed rate that converts the price to the contract amount", () => {
    expect(check()).toEqual({
      status: "ok",
      price,
      amount: 100_000,
      rate: {
        btcUsd: BigInt(rate.quotes[0].price),
        eurUsd: BigInt("1000000000000000000"),
        fixedAt,
      },
    });
  });

  it("has no rate to check on a payment in sats, whatever `rate` holds", () => {
    expect(check({ price: null, rate: null })).toEqual({ status: "none" });
    expect(check({ price: null, rate: "junk" })).toEqual({ status: "none" });
  });

  it("refuses an altered, missing or malformed rate", () => {
    const [quote] = rate.quotes;
    const signature = (quote.signature[0] === "0" ? "1" : "0") + quote.signature.slice(1);
    expect(check({ rate: { fixedAt, quotes: [{ ...quote, signature }] } })).toEqual(
      bad("signature")
    );
    for (const other of [null, undefined, {}, "junk"]) {
      expect(check({ rate: other })).toEqual(bad("signature"));
    }
  });

  it("refuses an amount one sat off", () => {
    expect(check({ params: { ...params, amount: 100_001 } })).toEqual(bad("conversion"));
    expect(check({ params: { ...params, amount: 99_999 } })).toEqual(bad("conversion"));
  });

  it("refuses a price that cannot be converted, without throwing", () => {
    for (const value of [1e300, Number.NaN, 1.5]) {
      expect(check({ price: { currency: "USD", value } })).toEqual(bad("conversion"));
    }
  });

  it("wants it fixed within the tolerance of this browser's own registration", () => {
    expect(check({ registeredAtSec: fixedAt - 600 }).status).toBe("ok");
    expect(check({ registeredAtSec: fixedAt + 600 }).status).toBe("ok");
    expect(check({ registeredAtSec: fixedAt - 601 })).toEqual(bad("time"));
    expect(check({ registeredAtSec: fixedAt + 601 })).toEqual(bad("time"));
    expect(check({ registeredAtSec: Number.NaN })).toEqual(bad("time"));
  });

  it.each([
    [13 * 3600, false],
    [DAY - 1, false],
    [DAY, true],
    [14 * DAY, true],
    [14 * DAY + 1, false],
  ])("claimAt %i s after fixedAt, with no registration time: %s", (after, ok) => {
    const result = check({
      params: { ...params, claimAt: fixedAt + after },
      registeredAtSec: undefined,
    });
    expect(result).toEqual(ok ? expect.objectContaining({ status: "ok" }) : bad("time"));
  });

  it("lifts the window's bounds under test timing, not its direction", () => {
    vi.stubEnv("NEXT_PUBLIC_ALLOW_TEST_TIMING", "true");
    const after = (sec: number) => check({ params: { ...params, claimAt: fixedAt + sec } });
    expect(after(60).status).toBe("ok");
    expect(after(0)).toEqual(bad("time"));
    expect(after(-60)).toEqual(bad("time"));
  });
});

describe("checkBuyerRate", () => {
  const window = 7 * DAY;
  const buyer = (o: Partial<Parameters<typeof checkBuyerRate>[0]> = {}) =>
    checkBuyerRate({ price, rate, params, disputeWindowSec: window, ...o });

  it("dates the rate with this browser's own record when it has one", () => {
    expect(buyer({ ownRegisteredAtSec: fixedAt })?.status).toBe("ok");
    expect(buyer({ ownRegisteredAtSec: fixedAt + 601 })).toEqual(bad("time"));
    // The record wins over the implied time, and needs no published timing.
    expect(buyer({ ownRegisteredAtSec: fixedAt, disputeWindowSec: DAY })?.status).toBe("ok");
    expect(buyer({ ownRegisteredAtSec: fixedAt, disputeWindowSec: undefined })?.status).toBe("ok");
  });

  it("without a record uses the time the verified claimAt implies", () => {
    expect(buyer()?.status).toBe("ok");
    // A rate a week older than a claimAt made to look fresh.
    expect(buyer({ params: { ...params, claimAt: fixedAt + 14 * DAY } })).toEqual(bad("time"));
  });

  it("answers nothing for a priced payment until the timing is known", () => {
    expect(buyer({ disputeWindowSec: undefined })).toBeNull();
    expect(buyer({ price: null, disputeWindowSec: undefined })).toEqual({ status: "none" });
  });
});
