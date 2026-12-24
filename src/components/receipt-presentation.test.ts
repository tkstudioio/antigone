import { describe, expect, it } from "vitest";

import {
  canActOnOrder,
  hoursMinutesLeft,
  receiptHeroText,
  timeLeftLabel,
} from "./receipt-presentation";

const NOW = Date.UTC(2026, 11, 19, 12, 0, 0);
const base = {
  status: "paid",
  amount: 5000,
  merchant: "Caffè Roma",
  claimAtMs: NOW + 6 * 86_400_000 + 3_600_000,
  arbitrateByMs: null,
  refundedAmount: null,
  justPaid: false,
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
  it("paid: received the first time, protected with a relative hint", () => {
    const hero = receiptHeroText({ ...base, justPaid: true });
    expect(hero.title).toBe("Payment received");
    expect(hero.tone).toBe("positive");
    expect(hero.line).toMatch(/^Protected until /);
    expect(hero.hint).toBe("6 days left");
    expect(receiptHeroText(base).title).toBe("Paid");
  });
  it("paid after the protection period says the merchant is being paid", () => {
    const hero = receiptHeroText({ ...base, claimAtMs: NOW - 1000 });
    expect(hero.hint).toBeNull();
    expect(hero.line).toContain("Caffè Roma is being paid");
  });
  it("completed, under review, refunded, resolved", () => {
    expect(receiptHeroText({ ...base, status: "released" }).line).toBe("Caffè Roma has been paid");
    const review = receiptHeroText({
      ...base,
      status: "disputed",
      arbitrateByMs: NOW + 3 * 86_400_000,
    });
    expect(review.title).toBe("Under review");
    expect(review.line).toMatch(/^An independent reviewer decides by /);
    expect(review.hint).toBe("3 days left");
    expect(receiptHeroText({ ...base, status: "refunded", refundedAmount: 1200 }).line).toBe(
      "1,200 sats is back with you"
    );
    expect(receiptHeroText({ ...base, status: "refunded" }).line).toBe(
      "5,000 sats is back with you"
    );
    expect(receiptHeroText({ ...base, status: "resolved", refundedAmount: 800 }).line).toContain(
      "800 sats came back to you"
    );
    expect(receiptHeroText({ ...base, status: "resolved" }).line).toContain(
      "Caffè Roma has been paid"
    );
  });
});

describe("hoursMinutesLeft", () => {
  it("counts whole hours past a day and pads the minutes", () => {
    const at = (h: number, m: number) => NOW + (h * 60 + m) * 60_000;
    expect(hoursMinutesLeft(at(143, 5), NOW)).toBe("143h 05m");
    expect(hoursMinutesLeft(at(0, 42), NOW)).toBe("0h 42m");
    expect(hoursMinutesLeft(NOW + 10_000, NOW)).toBe("0h 01m");
  });

  it("is null once the time has passed or is not a number", () => {
    expect(hoursMinutesLeft(NOW, NOW)).toBeNull();
    expect(hoursMinutesLeft(Number.NaN, NOW)).toBeNull();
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
