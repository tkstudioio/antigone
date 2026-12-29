import { describe, expect, it } from "vitest";

import { actionableFlags, flagText, rowNeedsAttention } from "@/lib/payment-flag-text";
import type { ExtraState } from "@/lib/merchant/extra-payments";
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
    for (const extraCoins of [[listed], undefined, null]) {
      expect(flagText("extra_coin", { ...twice, extraCoins })).toMatchObject({
        text: expect.stringMatching(/Refund the extra one/),
        actionable: true,
      });
    }
    expect(rowNeedsAttention({ ...twice, extraCoins: [listed] })).toBe(true);
  });

  const inPlace = /Don't refund this payment in its place/;
  const seen = (...states: ExtraState[]) => states.map((state) => ({ ...listed, state }));

  it("asks for no refund once no extra payment is left: the only one to refund is the good one", () => {
    for (const status of ["awaiting_payment", "paid", "disputed", "released"] as const) {
      const { label, text, actionable } = flagText("extra_coin", {
        ...twice,
        status,
        extraCoins: [],
      });
      expect(label).not.toBe("Paid twice");
      expect(text).toMatch(inPlace);
      // It may be under review or stuck, unseen: nothing says that it went back.
      expect(`${label} ${text}`).not.toMatch(/gone|not affected|Refund the extra one/);
      expect(actionable).toBe(false);
    }
    expect(rowNeedsAttention({ ...twice, extraCoins: [] })).toBe(false);
  });

  it("says that the extra payment may be stuck on-chain", () => {
    const stuck = { ...twice, flags: ["extra_coin", "unrolled"] as PaymentFlag[], extraCoins: [] };
    const { text, actionable } = flagText("extra_coin", stuck);
    expect(text).toMatch(/only you and the customer can move it, together/);
    expect(text).toMatch(inPlace);
    expect(actionable).toBe(true);
    const settled = flagText("extra_coin", { ...stuck, status: "released" });
    expect(settled).toMatchObject({ text, actionable: false });
  });

  it("asks for a refund only of an extra payment that can go back", () => {
    const say = (...states: ExtraState[]) =>
      flagText("extra_coin", { ...twice, extraCoins: seen(...states) });
    expect(say("refundable").label).toBe("Paid twice");
    expect(say("stuck", "refundable").label).toBe("Paid twice");
    expect(say("review").label).toBe("Extra payment under review");
    expect(say("stuck").text).toMatch(/cannot be refunded from here: contact support/);
    expect(say("unchecked").text).not.toMatch(/cannot be refunded/);
    for (const state of ["stuck", "unchecked"] as const) {
      expect(say(state)).toMatchObject({ text: expect.stringMatching(inPlace), actionable: true });
    }
  });

  it("is neutral in a list row whose extra payment may not be refundable", () => {
    for (const flag of ["carries_asset", "swept"] as const) {
      const row = { ...twice, flags: ["extra_coin", flag] as PaymentFlag[], extraCoins: [listed] };
      expect(flagText("extra_coin", row).label).toBe("Check the extra payment");
      expect(rowNeedsAttention(row)).toBe(true);
    }
  });

  it("says that an extra payment is what remains after a refund", () => {
    for (const extraCoins of [[listed], seen("refundable"), seen("review")]) {
      const { text } = flagText("extra_coin", { ...twice, status: "refunded", extraCoins });
      expect(text).toMatch(/already refunded.*still here/);
      // The refund may have been partial, and left the merchant their share.
      expect(text).not.toMatch(/nothing/);
    }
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
    expect(actionableFlags({ ...flags, extraCoins: [{ value: 1000 }] }).sort()).toEqual([
      "extra_coin",
      "renew_overdue",
      "spend_failing",
      "swept",
      "unreadable",
    ]);
    expect(actionableFlags({ ...flags, extraCoins: [] })).toEqual([]);
  });
});

describe("a late payment priced in a currency", () => {
  const late = { ...paid, flags: ["late"] as PaymentFlag[] };

  it("says what it was worth when detected, with the date of the rate", () => {
    const lateWorth = { value: "€48.70", at: "Dec 29, 2026, 3:04 PM" };
    const { label, text, actionable } = flagText("late", { ...late, lateWorth });
    expect(`${label}: ${text}`).toContain("Paid late: worth €48.70 when it was detected");
    expect(text).toContain("Dec 29, 2026, 3:04 PM");
    expect(actionable).toBe(true);
  });

  it("keeps the flag alone without it", () => {
    expect(flagText("late", { ...late, lateWorth: null }).text).not.toContain("worth");
  });
});
