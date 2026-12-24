import { describe, expect, it } from "vitest";
import {
  forwardAmount,
  forwardRefusal,
  invoiceSats,
  lightningOffered,
  maxLightningFee,
} from "@/lib/lightning/guards";

// A real mutinynet invoice of 2,056 sats (spike), long expired.
const BOLT11 =
  "lntbs20560n1p4jnfy3pp58glmlqlfzt6fv5gmyndkr78vgqsp9h3yq8p2vltquhr54c26zqwsdqqcqzzqxqrpc8sp5mvt08d0ltalx6l0l60q7x6gf54hhfnnsyyezrcsk8aawdkue7ufq9qxpqysgqsax78zwylhjxrqmgx6j5t3tphe24gtxwtuvvlz9ynn6k6fu3vvzxmq5rlhmsjelug6h8upvlggqdaxhkg9trn7xstxcck06htp8lcvgqp9x34u";

describe("maxLightningFee", () => {
  it("is 100 sats plus 1% rounded up", () => {
    expect(maxLightningFee(330)).toBe(104);
    expect(maxLightningFee(2000)).toBe(120);
    expect(maxLightningFee(10_000)).toBe(200);
    expect(maxLightningFee(10_001)).toBe(201);
  });
});

describe("lightningOffered", () => {
  const base = { enabled: true, amount: 1000, remainingMs: 600_000 };
  it("needs the flag, the solver limits and two minutes of window", () => {
    expect(lightningOffered(base)).toBe(true);
    expect(lightningOffered({ ...base, enabled: false })).toBe(false);
    expect(lightningOffered({ ...base, amount: 329 })).toBe(false);
    expect(lightningOffered({ ...base, amount: 330 })).toBe(true);
    expect(lightningOffered({ ...base, amount: 5_000_000 })).toBe(true);
    expect(lightningOffered({ ...base, amount: 5_000_001 })).toBe(false);
    expect(lightningOffered({ ...base, remainingMs: 120_000 })).toBe(true);
    expect(lightningOffered({ ...base, remainingMs: 119_999 })).toBe(false);
  });

  it("fails closed on non-finite input", () => {
    for (const bad of [NaN, Infinity]) {
      expect(lightningOffered({ ...base, amount: bad })).toBe(false);
      expect(lightningOffered({ ...base, remainingMs: bad })).toBe(false);
    }
  });
});

describe("invoiceSats", () => {
  it("reads the amount of an invoice, else null", () => {
    expect(invoiceSats(BOLT11)).toBe(2056);
    expect(invoiceSats("lnbc-nonsense")).toBeNull();
    expect(invoiceSats("")).toBeNull();
  });
});

describe("forwardAmount", () => {
  const at = (balance: number) => forwardAmount({ amount: 1000, balance, dust: 330 });
  it("sends the amount, plus change too small to stay behind", () => {
    expect(at(999)).toBeNull();
    expect(at(NaN)).toBeNull();
    expect(at(1000)).toBe(1000);
    expect(at(1001)).toBe(1001);
    expect(at(1329)).toBe(1329);
    expect(at(1330)).toBe(1000);
  });
});

describe("forwardRefusal", () => {
  const base = {
    status: "awaiting_payment",
    hasContract: true,
    paidAmount: null,
    claimAtSec: 10_000,
    nowSec: 1_000,
    fundedAtContract: false,
    alreadyForwarded: false,
  };
  const refusal = (o: Partial<Parameters<typeof forwardRefusal>[0]>) =>
    forwardRefusal({ ...base, ...o });

  it("allows an unpaid payment with a contract", () => {
    expect(refusal({})).toBeNull();
    expect(refusal({ status: "expired" })).toBeNull();
    expect(refusal({ claimAtSec: 4600 })).toBeNull();
  });

  it("refuses another status, no contract or a coin already counted", () => {
    expect(refusal({ status: "paid" })).toBe("status");
    expect(refusal({ status: "created" })).toBe("status");
    expect(refusal({ hasContract: false })).toBe("status");
    expect(refusal({ paidAmount: 10 })).toBe("status");
  });

  it("refuses close to claimAt and on a non-finite time", () => {
    expect(refusal({ claimAtSec: 4599 })).toBe("claim-soon");
    expect(refusal({ claimAtSec: NaN })).toBe("claim-soon");
  });

  it("checks already-forwarded, then already-funded, then status, then time", () => {
    const all = { status: "paid", claimAtSec: 0, fundedAtContract: true, alreadyForwarded: true };
    expect(refusal(all)).toBe("already-forwarded");
    expect(refusal({ ...all, alreadyForwarded: false })).toBe("already-funded");
    expect(refusal({ ...all, alreadyForwarded: false, fundedAtContract: false })).toBe("status");
    expect(refusal({ claimAtSec: 0 })).toBe("claim-soon");
  });
});
