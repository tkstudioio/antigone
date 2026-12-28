import { describe, expect, it } from "vitest";

import { actionableFlags, flagText, rowNeedsAttention } from "@/lib/payment-flag-text";
import { PAYMENT_FLAGS, type PaymentFlag } from "@/lib/payment-flags";

const paid = { status: "paid", amount: 1000, paidAmount: 1000 } as const;

describe("flagText", () => {
  it("never tells a paid payment not to ship because of another coin", () => {
    for (const flag of ["carries_asset", "coin_at_risk", "underpaid"] as const) {
      const { text, actionable } = flagText(flag, paid);
      expect(text).not.toMatch(/ship|refund them/i);
      expect(actionable).toBe(false);
    }
  });

  it("warns while the payment is unpaid", () => {
    for (const status of ["awaiting_payment", "expired"] as const) {
      const unpaid = { ...paid, status };
      expect(flagText("carries_asset", unpaid)).toMatchObject({ actionable: true });
      expect(flagText("carries_asset", unpaid).text).toMatch(/Do not ship/);
      expect(flagText("coin_at_risk", unpaid).actionable).toBe(true);
      expect(flagText("underpaid", { ...unpaid, paidAmount: 995 }).text).toMatch(/paid less/);
    }
  });
});

describe("a coin forced on-chain", () => {
  it("says who can move it while it may be the payment's own", () => {
    for (const status of ["paid", "disputed", "awaiting_payment"] as const) {
      const { text, actionable } = flagText("unrolled", { ...paid, status });
      expect(text).toMatch(/only you and the customer/);
      expect(actionable).toBe(true);
    }
  });

  it("is about another transfer once the payment's own coin is found, or it settled", () => {
    const other = { text: expect.stringMatching(/not affected/), actionable: false };
    expect(flagText("unrolled", { ...paid, ownCoinLive: true })).toMatchObject(other);
    expect(flagText("unrolled", { ...paid, status: "released" })).toMatchObject(other);
  });

  it("speaks to the arbiter as such", () => {
    const { text } = flagText("unrolled", { ...paid, status: "disputed", audience: "admin" });
    expect(text).toMatch(/only the merchant and the buyer/);
  });
});

describe("a customer who paid twice", () => {
  const twice = { ...paid, flags: ["extra_coin"] as PaymentFlag[], buyerRelease: false };
  const listed = { outpoint: `${"b".repeat(64)}:0`, value: 1000 };

  it("asks to refund the extra payment while there is one", () => {
    for (const extraCoins of [[listed], undefined]) {
      expect(flagText("extra_coin", { ...twice, extraCoins })).toMatchObject({
        text: expect.stringMatching(/Refund the extra one/),
        actionable: true,
      });
    }
    expect(rowNeedsAttention({ ...twice, extraCoins: [listed] })).toBe(true);
  });

  it("asks for no refund once no extra payment is left: the only one to refund is the good one", () => {
    for (const status of ["awaiting_payment", "paid", "disputed", "released"] as const) {
      const payment = { ...twice, status, extraCoins: [] };
      const { label, text, actionable } = flagText("extra_coin", payment);
      expect(label).not.toBe("Paid twice");
      expect(text).not.toMatch(/Refund the extra one/);
      expect(text).toMatch(/not affected/);
      expect(actionable).toBe(false);
    }
    expect(rowNeedsAttention({ ...twice, extraCoins: [] })).toBe(false);
  });

  it("goes on telling when the extra payment may be stuck on-chain, not gone", () => {
    const stuck = { ...twice, flags: ["extra_coin", "unrolled"] as PaymentFlag[], extraCoins: [] };
    // The list does not know where the payment's own coin is; the detail does. Both say it.
    for (const ownCoinLive of [true, undefined]) {
      const payment = { ...stuck, ownCoinLive };
      expect(actionableFlags(payment)).toContain("extra_coin");
      const { text } = flagText("extra_coin", payment);
      expect(text).toMatch(/only you and the customer can move it, together/);
      expect(text).toMatch(/Don't refund this payment/);
    }
    expect(flagText("extra_coin", { ...stuck, status: "released" }).actionable).toBe(false);
  });
});

describe("rowNeedsAttention", () => {
  const row = { ...paid, buyerRelease: false };

  it("asks to review a late payment until it settles", () => {
    expect(rowNeedsAttention({ ...row, flags: ["late"] })).toBe(true);
    for (const status of ["released", "refunded", "resolved"] as const) {
      expect(rowNeedsAttention({ ...row, status, flags: ["late", "coin_at_risk"] })).toBe(false);
    }
  });

  it("keeps only what an extra coin can still need once the payment settled", () => {
    const settled = { ...row, status: "released", flags: [...PAYMENT_FLAGS] } as const;
    const flags = { ...settled, flags: [...PAYMENT_FLAGS] };
    expect(actionableFlags({ ...flags, extraCoins: [{}] }).sort()).toEqual([
      "extra_coin",
      "renew_overdue",
      "swept",
    ]);
    expect(actionableFlags({ ...flags, extraCoins: [] })).toEqual([]);
  });
});
