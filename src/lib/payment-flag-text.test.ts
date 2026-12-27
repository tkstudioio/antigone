import { describe, expect, it } from "vitest";

import { actionableFlags, flagText, rowNeedsAttention } from "@/lib/payment-flag-text";
import { PAYMENT_FLAGS } from "@/lib/payment-flags";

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
