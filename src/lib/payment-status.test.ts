import { describe, expect, it } from "vitest";
import {
  ALLOWED,
  PAYMENT_STATUSES,
  canTransition,
  receiptActsOnCoin,
  type PaymentStatus,
} from "./payment-status";

// The status machine of docs/lifecycle.md: every pair not listed here is forbidden.
const EXPECTED: [PaymentStatus, PaymentStatus][] = [
  ["created", "awaiting_payment"],
  ["created", "expired"],
  ["awaiting_payment", "paid"],
  ["awaiting_payment", "expired"],
  // An underpaid coin refunded by the merchant or claimed after T (R-P2-27).
  ["awaiting_payment", "refunded"],
  ["awaiting_payment", "released"],
  // The buyer disputed an underpaid coin: the contract lets it, being funded.
  ["awaiting_payment", "disputed"],
  // A late payment after the checkout TTL is still a payment (Review Focus 3).
  ["expired", "paid"],
  ["expired", "refunded"],
  ["expired", "released"],
  ["expired", "disputed"],
  ["paid", "released"],
  ["paid", "refunded"],
  ["paid", "disputed"],
  ["disputed", "resolved"],
  ["disputed", "refunded"],
];

describe("payment status machine", () => {
  it("lists every status of the Prisma enum", () => {
    expect([...PAYMENT_STATUSES].sort()).toEqual(
      [
        "created",
        "awaiting_payment",
        "paid",
        "released",
        "refunded",
        "disputed",
        "resolved",
        "expired",
      ].sort()
    );
    expect(Object.keys(ALLOWED).sort()).toEqual([...PAYMENT_STATUSES].sort());
  });

  it.each(EXPECTED)("allows %s → %s", (from, to) => {
    expect(canTransition(from, to)).toBe(true);
  });

  const forbidden = PAYMENT_STATUSES.flatMap((from) =>
    PAYMENT_STATUSES.filter((to) => !EXPECTED.some(([f, t]) => f === from && t === to)).map(
      (to) => [from, to] as [PaymentStatus, PaymentStatus]
    )
  );

  it("forbids the other pairs, staying put included", () => {
    expect(forbidden).toHaveLength(8 * 8 - EXPECTED.length);
  });

  it.each(forbidden)("forbids %s → %s", (from, to) => {
    expect(canTransition(from, to)).toBe(false);
  });

  it("has terminal states", () => {
    for (const terminal of ["released", "refunded", "resolved"] as const) {
      expect(ALLOWED[terminal]).toEqual([]);
    }
  });
});

describe("receiptActsOnCoin", () => {
  it("is true while the buyer's coin can still be released or renewed from the receipt", () => {
    expect(receiptActsOnCoin("paid", 100_000)).toBe(true);
    expect(receiptActsOnCoin("awaiting_payment", null)).toBe(true);
    expect(receiptActsOnCoin("awaiting_payment", 99_500)).toBe(true);
    expect(receiptActsOnCoin("expired", 99_500)).toBe(true); // underpaid
  });

  it("is false once the coin settled, went to dispute, or nothing was paid", () => {
    for (const status of ["released", "refunded", "resolved", "disputed", "created"] as const) {
      expect(receiptActsOnCoin(status, 100_000)).toBe(false);
    }
    expect(receiptActsOnCoin("expired", null)).toBe(false);
  });
});
