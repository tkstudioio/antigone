import { describe, expect, it } from "vitest";
import {
  SALE_CLOCK_TOLERANCE_MS,
  checkSale,
  createSaleBook,
  saleSinceMs,
  type Sale,
} from "./paid-check";
import type { Price } from "@/lib/rate/money";
import type { RateCheck } from "@/lib/rate/check";

const sale: Sale = { ask: { amount: 100_000 }, startedAtMs: 1_800_000_000_000 };
const base: Parameters<typeof checkSale>[0] = {
  sale,
  created: { id: "pay_a", amount: 100_000, price: null },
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
        created: { id: "pay_a", amount: 1_000, price: null },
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

describe("checkSale, a sale priced in a currency", () => {
  const price = { currency: "EUR", value: 1250 } as const;
  const priced: Sale = { ask: { price }, startedAtMs: sale.startedAtMs };
  const sinceSec = saleSinceMs(priced) / 1000;
  const rateOk = (patch: { price?: Price; amount?: number; fixedAt?: number } = {}): RateCheck => ({
    status: "ok",
    price: patch.price ?? price,
    amount: patch.amount ?? 27_691,
    rate: { fixedAt: patch.fixedAt ?? sinceSec + 60, btcUsd: BigInt(1), eurUsd: BigInt(1) },
  });
  const verified = (rateCheck: RateCheck | null, amount = 27_691) => ({
    status: "verified" as const,
    amount,
    rateCheck,
  });
  const good: Partial<typeof base> = {
    sale: priced,
    created: { id: "pay_a", amount: null, price },
    verification: verified(rateOk()),
  };
  const pricedCheck = (patch: Partial<typeof base>) => check({ ...good, ...patch });
  const HOLD_RATE =
    "The exchange rate of this payment could not be verified. Don't hand over the goods.";

  it("is paid with the verified sats when the price, the rate and the money agree", () => {
    expect(pricedCheck({})).toEqual({ kind: "paid", amount: 27_691 });
    expect(pricedCheck({ verification: verified(rateOk({ fixedAt: sinceSec })) }).kind).toBe(
      "paid"
    );
  });

  it("waits, with no amount yet, until the buyer registers", () => {
    expect(
      pricedCheck({
        detail: { id: "pay_a", status: "created" },
        verification: { status: "no-contract" },
        received: undefined,
      })
    ).toEqual({ kind: "waiting" });
  });

  it("refuses at once a payment created for no price, another value or another currency", () => {
    for (const other of [
      null,
      { currency: "EUR", value: 125 } as const,
      { currency: "USD", value: 1250 } as const,
    ]) {
      expect(
        pricedCheck({
          created: { id: "pay_a", amount: null, price: other },
          detail: undefined,
        })
      ).toMatchObject({ kind: "problem", text: expect.stringMatching(/another amount/) });
    }
  });

  it("refuses a link that does not match", () => {
    expect(pricedCheck({ linkMatches: false }).kind).toBe("problem");
  });

  it("is not paid until the contract is verified and its rate checked", () => {
    expect(pricedCheck({ verification: { status: "loading" } }).kind).toBe("checking");
    expect(pricedCheck({ verification: verified(null) }).kind).toBe("checking");
    expect(pricedCheck({ verification: { status: "verified", amount: 27_691 } }).kind).toBe(
      "checking"
    );
    expect(pricedCheck({ verification: { status: "blocked" } }).kind).toBe("problem");
  });

  it("never says paid on a rate that does not verify, and says so before payment too", () => {
    for (const reason of ["signature", "conversion", "time"] as const) {
      for (const status of ["awaiting_payment", "paid"]) {
        expect(
          pricedCheck({
            detail: { id: "pay_a", status },
            verification: verified({ status: "bad", reason }),
          })
        ).toEqual({ kind: "problem", text: HOLD_RATE });
      }
    }
  });

  it("refuses a rate older than the sale", () => {
    expect(pricedCheck({ verification: verified(rateOk({ fixedAt: sinceSec - 1 })) })).toEqual({
      kind: "problem",
      text: HOLD_RATE,
    });
  });

  it("refuses a rate that was checked for another price, or for other sats, than the sale's", () => {
    for (const rateCheck of [
      rateOk({ price: { currency: "EUR", value: 125 } }),
      rateOk({ price: { currency: "USD", value: 1250 } }),
      rateOk({ amount: 100 }),
      { status: "none" } as const,
    ]) {
      expect(pricedCheck({ verification: verified(rateCheck) })).toMatchObject({
        kind: "problem",
        text: expect.stringMatching(/another amount/),
      });
    }
  });

  it("still needs the money on the network", () => {
    expect(pricedCheck({ received: { state: "none", old: false } }).kind).toBe("checking");
    expect(pricedCheck({ received: { state: "none", old: true } }).kind).toBe("problem");
    expect(pricedCheck({ alreadyCounted: true }).kind).toBe("problem");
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
