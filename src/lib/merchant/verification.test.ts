import { expect, it } from "vitest";
import type { VerifiedPayment } from "@/lib/contract/verify";
import { anchorVerification } from "./verification";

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
