import { expect, it } from "vitest";
import type { VerifiedPayment } from "@/lib/contract/verify";
import { anchorVerification, withRateCheck } from "./verification";

it("anchorVerification holds the contract's date against when its money arrived", () => {
  const paidAtMs = 1_800_000_000_000;
  const at = (claimAt: number) => ({
    status: "verified" as const,
    verified: { params: { claimAt } } as VerifiedPayment,
  });
  const soon = at(paidAtMs / 1000 + 7 * 86_400);
  const far = at(paidAtMs / 1000 + 15 * 86_400);
  expect(anchorVerification(soon, paidAtMs)).toBe(soon);
  expect(anchorVerification(far, paidAtMs)).toEqual({ status: "blocked", mismatches: ["timing"] });
  // Before any money there is nothing to hold it against.
  expect(anchorVerification(far, null)).toBe(far);
  expect(anchorVerification({ status: "locked" }, paidAtMs)).toEqual({ status: "locked" });
});

const price = { currency: "USD" as const, value: 5000 };

it("withRateCheck: a bad rate leaves the merchant's contract verified", () => {
  const verification = {
    status: "verified" as const,
    verified: { params: { amount: 5000, claimAt: 1_800_000_000 } } as VerifiedPayment,
  };
  expect(withRateCheck(verification, { price, rate: null })).toEqual({
    ...verification,
    rateCheck: { status: "bad", reason: "signature" },
  });
  expect(withRateCheck(verification, { price: null, rate: null }).rateCheck).toEqual({
    status: "none",
  });
});

it("withRateCheck: nothing is said about the rate before the contract is verified", () => {
  for (const status of ["loading", "locked", "no-contract"] as const) {
    expect(withRateCheck({ status }, { price, rate: null })).toEqual({ status, rateCheck: null });
  }
  expect(withRateCheck({ status: "loading" }, undefined).rateCheck).toBeNull();
});
