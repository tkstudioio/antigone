import { describe, expect, it } from "vitest";
import { isConfirmedPaid, reportedPaidProblem } from "./paid-check";

describe("isConfirmedPaid", () => {
  it("needs the network to agree with the gateway", () => {
    for (const status of ["paid", "released"]) {
      expect(isConfirmedPaid(status, "held")).toBe(true);
      expect(isConfirmedPaid(status, "settled")).toBe(true);
      expect(isConfirmedPaid(status, "none")).toBe(false);
      expect(isConfirmedPaid(status, undefined)).toBe(false);
    }
    expect(isConfirmedPaid("awaiting_payment", "held")).toBe(false);
  });
});

describe("reportedPaidProblem", () => {
  it("is silent while the check runs, and says why it cannot finish", () => {
    expect(reportedPaidProblem("loading", false)).toBeNull();
    expect(reportedPaidProblem("verified", false)).toBeNull();
    expect(reportedPaidProblem("verified", true)).toMatch(/network/);
    for (const state of ["locked", "identity-mismatch", "error", "blocked", "no-contract"] as const)
      expect(reportedPaidProblem(state, false)).toBeTruthy();
  });
});
