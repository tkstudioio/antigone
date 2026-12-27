import { describe, expect, it } from "vitest";
import { isSwapped } from "@/lib/checkout-key";
import type { ContractBackup } from "@/lib/contract-backup";
import type { VerifiedPayment } from "@/lib/contract/verify";
import { receiptContract, showsDisputeChat } from "./receipt-contract";

const contract = (address: string) => ({ ok: true, address }) as unknown as VerifiedPayment;
const first = contract("tark1first");
const second = contract("tark1second");
const pinned = { contract: { address: "tark1first" } as ContractBackup };

describe("receiptContract", () => {
  it("pays and acts on the gateway's verified contract until one is kept", () => {
    const input = { pinned: null, stored: null, shown: first, verified: first };
    expect(receiptContract(input)).toEqual({ swapped: false, payable: first, active: first });
  });

  it("a second valid contract for the same key is never paid; the first stays the one acted on", () => {
    expect(receiptContract({ pinned, stored: first, shown: second, verified: second })).toEqual({
      swapped: true,
      payable: null,
      active: first,
    });
  });

  it("does not act on the second one while the first is being rebuilt, nor if that fails", () => {
    const result = receiptContract({ pinned, stored: null, shown: second, verified: second });
    expect(result.active).toBeNull();
  });

  it("'no contract' from the gateway is a swap too", () => {
    expect(receiptContract({ pinned, stored: first, shown: null, verified: null })).toEqual({
      swapped: true,
      payable: null,
      active: first,
    });
    expect(isSwapped(null, null)).toBe(false);
  });

  it("keeps acting on it when the check fails or the gateway does not answer", () => {
    const failed = receiptContract({ pinned, stored: first, shown: first, verified: null });
    expect(failed).toEqual({ swapped: false, payable: null, active: first });
    const silent = receiptContract({ pinned, stored: first, shown: undefined, verified: null });
    expect(silent).toEqual({ swapped: false, payable: null, active: first });
  });
});

describe("showsDisputeChat", () => {
  it("opens for a reason, a status, or a coin under review", () => {
    const none = { disputeOpened: false, status: "paid", coin: null } as const;
    expect(showsDisputeChat(none)).toBe(false);
    expect(showsDisputeChat({ ...none, coin: { at: "open", value: 1 } })).toBe(false);
    expect(showsDisputeChat({ ...none, disputeOpened: true })).toBe(true);
    expect(showsDisputeChat({ ...none, status: "disputed" })).toBe(true);
    expect(showsDisputeChat({ ...none, coin: { at: "disputed", value: 1 } })).toBe(true);
  });
});
