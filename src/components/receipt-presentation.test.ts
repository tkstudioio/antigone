import { describe, expect, it } from "vitest";

import { canActOnOrder, receiptHeroText, timeLeftLabel } from "./receipt-presentation";

const NOW = Date.UTC(2026, 11, 19, 12, 0, 0);
const base = {
  status: "paid",
  amount: 5000,
  merchant: "Caffè Roma",
  arbitrateByMs: null,
  refundedAmount: null,
  nowMs: NOW,
};

describe("timeLeftLabel", () => {
  it("uses the largest unit", () => {
    expect(timeLeftLabel(NOW + 6 * 86_400_000 + 5_000, NOW)).toBe("6 days left");
    expect(timeLeftLabel(NOW + 86_400_000, NOW)).toBe("1 day left");
    expect(timeLeftLabel(NOW + 5 * 3_600_000, NOW)).toBe("5 hours left");
    expect(timeLeftLabel(NOW + 20_000, NOW)).toBe("1 minute left");
    expect(timeLeftLabel(NOW + 12 * 60_000, NOW)).toBe("12 minutes left");
  });
  it("is null once passed or for a bad date", () => {
    expect(timeLeftLabel(NOW, NOW)).toBeNull();
    expect(timeLeftLabel(NOW - 1, NOW)).toBeNull();
    expect(timeLeftLabel(Number.NaN, NOW)).toBeNull();
  });
});

describe("receiptHeroText", () => {
  it("says nothing while the payment is simply paid", () => {
    expect(receiptHeroText(base)).toBeNull();
  });
  it("completed, under review, refunded, resolved", () => {
    expect(receiptHeroText({ ...base, status: "released" })?.line).toBe("Caffè Roma has been paid");
    const review = receiptHeroText({
      ...base,
      status: "disputed",
      arbitrateByMs: NOW + 3 * 86_400_000,
    });
    expect(review?.title).toBe("Under review");
    expect(review?.line).toMatch(/^An independent reviewer decides by /);
    expect(review?.hint).toBe("3 days left");
    expect(receiptHeroText({ ...base, status: "refunded", refundedAmount: 1200 })?.line).toBe(
      "1,200 sats is back with you"
    );
    expect(receiptHeroText({ ...base, status: "refunded" })?.line).toBe(
      "5,000 sats is back with you"
    );
    expect(receiptHeroText({ ...base, status: "resolved", refundedAmount: 800 })?.line).toContain(
      "800 sats came back to you"
    );
    expect(receiptHeroText({ ...base, status: "resolved" })?.line).toContain(
      "Caffè Roma has been paid"
    );
  });
});

describe("canActOnOrder", () => {
  it("only while paid and protected", () => {
    expect(canActOnOrder("paid", NOW + 1, NOW)).toBe(true);
    expect(canActOnOrder("paid", NOW, NOW)).toBe(false);
    expect(canActOnOrder("paid", null, NOW)).toBe(false);
    expect(canActOnOrder("disputed", NOW + 1, NOW)).toBe(false);
  });
});
