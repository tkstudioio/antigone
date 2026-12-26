import { describe, expect, it } from "vitest";
import {
  SALE_CLOCK_TOLERANCE_MS,
  checkSale,
  createSaleBook,
  saleSinceMs,
  type Sale,
} from "./paid-check";

const sale: Sale = { amount: 100_000, startedAtMs: 1_800_000_000_000 };
const base: Parameters<typeof checkSale>[0] = {
  sale,
  created: { id: "pay_a", amount: 100_000 },
  linkMatches: true,
  gone: false,
  detail: { id: "pay_a", status: "paid" },
  verification: { status: "verified", amount: 100_000 },
  received: { state: "held", old: false },
  networkError: false,
  alreadyCounted: false,
};
const check = (patch: Partial<typeof base>) => checkSale({ ...base, ...patch });
const kind = (patch: Partial<typeof base>) => check(patch).kind;

describe("checkSale", () => {
  it("is paid with the verified amount when everything agrees", () => {
    expect(check({})).toEqual({ kind: "paid", amount: 100_000 });
    expect(
      kind({
        detail: { id: "pay_a", status: "released" },
        received: { state: "settled", old: false },
      })
    ).toBe("paid");
  });

  it("refuses a contract for another amount than the typed one, before and after payment", () => {
    for (const status of ["awaiting_payment", "paid", "released"]) {
      expect(
        kind({
          detail: { id: "pay_a", status },
          verification: { status: "verified", amount: 1_000 },
        })
      ).toBe("problem");
    }
  });

  it("refuses a payment created for another amount, even if everything else then agrees", () => {
    expect(
      kind({
        created: { id: "pay_a", amount: 1_000 },
        verification: { status: "verified", amount: 1_000 },
      })
    ).toBe("problem");
  });

  it("never shows a link made for another order, nor waits for a payment that is gone", () => {
    const waiting = { detail: { id: "pay_a", status: "created" } };
    expect(kind(waiting)).toBe("waiting");
    expect(kind({ ...waiting, linkMatches: false })).toBe("problem");
    expect(kind({ detail: undefined, linkMatches: false })).toBe("problem");
    expect(kind({ ...waiting, gone: true })).toBe("problem");
  });

  it("refuses another payment's answer", () => {
    expect(kind({ detail: { id: "pay_b", status: "paid" } })).toBe("problem");
  });

  it("refuses an older, really paid payment served under the created id", () => {
    expect(check({ received: { state: "none", old: true } })).toMatchObject({
      kind: "problem",
      text: expect.stringMatching(/older than this sale/),
    });
    expect(kind({ alreadyCounted: true })).toBe("problem");
  });

  it("keeps checking while the network has nothing, and says why it cannot finish", () => {
    expect(kind({ received: undefined })).toBe("checking");
    expect(kind({ received: { state: "none", old: false } })).toBe("checking");
    expect(kind({ received: undefined, networkError: true })).toBe("problem");
    expect(kind({ verification: { status: "loading" } })).toBe("checking");
    for (const status of [
      "locked",
      "identity-mismatch",
      "error",
      "blocked",
      "no-contract",
    ] as const) {
      expect(kind({ verification: { status } })).toBe("problem");
    }
  });

  it("waits while the gateway reports nothing, whatever the network shows", () => {
    expect(kind({ detail: undefined })).toBe("waiting");
    expect(kind({ detail: { id: "pay_a", status: "awaiting_payment" } })).toBe("waiting");
    expect(
      kind({
        detail: { id: "pay_a", status: "created" },
        verification: { status: "no-contract" },
        received: undefined,
      })
    ).toBe("waiting");
  });
});

describe("saleSinceMs", () => {
  it("allows for the two clocks", () => {
    expect(saleSinceMs(sale)).toBe(sale.startedAtMs - SALE_CLOCK_TOLERANCE_MS);
  });
});

describe("createSaleBook", () => {
  it("counts one customer's money for one sale only", () => {
    const book = createSaleBook();
    const next = { ...sale };
    expect(book.isCounted("tark1a", sale)).toBe(false);
    book.count("tark1a", sale);
    expect(book.isCounted("tark1a", sale)).toBe(false);
    expect(book.isCounted("tark1a", next)).toBe(true);
    book.count("tark1a", next);
    expect(book.isCounted("tark1a", next)).toBe(true);
    expect(book.isCounted("tark1b", next)).toBe(false);
  });
});
