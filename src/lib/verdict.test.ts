import { describe, expect, it } from "vitest";
import { PAYMENT_PARAMS as P } from "./contract/fixtures";
import { buildSpend, CONTRACT_DUST } from "./contract/spend";
import { computeVerdictSplit } from "./verdict";

const A = P.amount;
const F = P.fee;
const base = { value: A, amount: A, fee: F, dust: CONTRACT_DUST };

// What the script pays: [merchant, buyer, fee] amounts with zero legs omitted.
// `arbitrate` (the arbiter) and `partialRefund` (merchant and buyer) share one layout and one set
// of share rules: the split helper must agree with both builders.
const payouts = (value: number, merchantShare: number, fn: "arbitrate" | "partialRefund") =>
  buildSpend(fn, {
    params: P,
    vtxo: { txid: "00".repeat(32), vout: 0, value },
    at: fn === "arbitrate" ? "disputed" : "open",
    split: { merchantShare },
  }).outputs.map((o) => o.amount);

describe("computeVerdictSplit", () => {
  it("full refund: merchant leg omitted", () => {
    const s = computeVerdictSplit({ ...base, buyerAmount: A - F });
    expect(s).toEqual({ merchant: 0, buyer: A - F, fee: F, outputs: ["buyer", "fee"] });
  });

  it("full release: buyer leg omitted", () => {
    const s = computeVerdictSplit({ ...base, buyerAmount: 0 });
    expect(s).toEqual({ merchant: A - F, buyer: 0, fee: F, outputs: ["merchant", "fee"] });
  });

  it("splits odd sats exactly", () => {
    const s = computeVerdictSplit({ ...base, buyerAmount: Math.floor((A - F) / 2) + 1 });
    expect(s.merchant + s.buyer + s.fee).toBe(A);
    expect(s.outputs).toEqual(["merchant", "buyer", "fee"]);
  });

  it("refuses a leg at or below dust, accepts one just above", () => {
    expect(() => computeVerdictSplit({ ...base, buyerAmount: CONTRACT_DUST })).toThrow(/dust/);
    expect(() => computeVerdictSplit({ ...base, buyerAmount: A - F - CONTRACT_DUST })).toThrow(
      /dust/
    );
    expect(computeVerdictSplit({ ...base, buyerAmount: CONTRACT_DUST + 1 }).buyer).toBe(
      CONTRACT_DUST + 1
    );
  });

  it("refuses a buyer amount above value − fee, and bad input", () => {
    expect(() => computeVerdictSplit({ ...base, buyerAmount: A - F + 1 })).toThrow(/exceeds/);
    expect(() => computeVerdictSplit({ ...base, buyerAmount: -1 })).toThrow(/integer/);
    expect(() => computeVerdictSplit({ ...base, buyerAmount: 1.5 })).toThrow(/integer/);
  });

  it("refuses a coin worth only the fee", () => {
    expect(() => computeVerdictSplit({ ...base, value: F, buyerAmount: 0 })).toThrow(/fee/);
  });

  it("surplus: merchant above amount − fee only when the buyer gets 0 and the surplus is dust", () => {
    const small = A + 100;
    expect(computeVerdictSplit({ ...base, value: small, buyerAmount: 0 }).merchant).toBe(small - F);
    const big = A + 1000;
    expect(() => computeVerdictSplit({ ...base, value: big, buyerAmount: 0 })).toThrow(/amount/);
    expect(computeVerdictSplit({ ...base, value: big, buyerAmount: 1000 }).merchant).toBe(A - F);
  });

  for (const fn of ["arbitrate", "partialRefund"] as const) {
    it(`agrees with buildSpend('${fn}') on every split it returns`, () => {
      for (const [value, buyerAmount] of [
        [A, A - F],
        [A, 0],
        [A, 12_345],
        [A, Math.floor((A - F) / 2) + 1],
        [A + 100, 0],
        [A + 1000, 1000],
      ]) {
        const s = computeVerdictSplit({ ...base, value, buyerAmount });
        expect(payouts(value, s.merchant, fn)).toEqual(
          [s.merchant, s.buyer, s.fee].filter((n) => n > 0)
        );
      }
    });

    it(`whatever buildSpend('${fn}') refuses, it refuses`, () => {
      for (const buyerAmount of [1, CONTRACT_DUST, A - F - 1, A - F - CONTRACT_DUST]) {
        let refused = false;
        try {
          payouts(A, A - F - buyerAmount, fn);
        } catch {
          refused = true;
        }
        const ours = () => computeVerdictSplit({ ...base, buyerAmount });
        if (refused) expect(ours).toThrow();
        else expect(ours).not.toThrow();
      }
    });
  }
});
