import type { Swap } from "@arkade-os/swap";
import { describe, expect, it } from "vitest";
import {
  currentSwap,
  isLiveSwap,
  lightningActivity,
  lightningStage,
  toLnSwap,
  UNKNOWN,
  type LnSwap,
} from "@/lib/lightning/stage";

// A real mutinynet invoice of 2,056 sats (spike), long expired.
const BOLT11 =
  "lntbs20560n1p4jnfy3pp58glmlqlfzt6fv5gmyndkr78vgqsp9h3yq8p2vltquhr54c26zqwsdqqcqzzqxqrpc8sp5mvt08d0ltalx6l0l60q7x6gf54hhfnnsyyezrcsk8aawdkue7ufq9qxpqysgqsax78zwylhjxrqmgx6j5t3tphe24gtxwtuvvlz9ynn6k6fu3vvzxmq5rlhmsjelug6h8upvlggqdaxhkg9trn7xstxcck06htp8lcvgqp9x34u";

const nowMs = 1_800_000_000_000;

const swap = (o: Partial<LnSwap> = {}): LnSwap => ({
  id: "rfq:a",
  outcome: "open",
  bolt11: BOLT11,
  takeSats: 2000,
  invoiceSats: 2056,
  feeSats: 56,
  expiresAtMs: nowMs + 60_000,
  createdAtMs: nowMs - 1000,
  refundAtMs: null,
  failure: null,
  ...o,
});

const base: Parameters<typeof lightningStage>[0] = {
  action: "none",
  quote: null,
  error: null,
  refusal: null,
  swap: null,
  forward: null,
  walletSats: 0,
  amount: 2000,
  nowMs,
};
const stage = (o: Partial<typeof base>) => lightningStage({ ...base, ...o });

describe("toLnSwap", () => {
  it("turns bigint amounts into numbers and seconds into milliseconds", () => {
    const leg = (amount: number) => ({ asset: "x", amount: BigInt(amount) });
    const source = {
      id: "rfq:a",
      outcome: "open",
      artifact: { kind: "invoice", bolt11: BOLT11 },
      take: leg(2000),
      give: leg(2056),
      fee: leg(56),
      expiresAt: 100,
      createdAt: 40,
    } as unknown as Swap;
    expect(toLnSwap(source)).toEqual(swap({ expiresAtMs: 100_000, createdAtMs: 40_000 }));
  });
});

describe("currentSwap", () => {
  it("ignores other amounts", () => {
    expect(currentSwap([swap({ takeSats: 1 })], 2000)).toBeNull();
  });

  it("takes a paid swap over a newer unpaid one, and unpaid over ended", () => {
    const paid = swap({ id: "paid", outcome: "funded", createdAtMs: 1 });
    const open = swap({ id: "open", createdAtMs: 2 });
    const lapsed = swap({ id: "lapsed", outcome: "lapsed", createdAtMs: 3 });
    expect(currentSwap([open, paid, lapsed], 2000)?.id).toBe("paid");
    expect(currentSwap([lapsed, open], 2000)?.id).toBe("open");
    expect(currentSwap([lapsed], 2000)?.id).toBe("lapsed");
  });

  it("takes the newest", () => {
    const list = [swap({ id: "old", createdAtMs: 1 }), swap({ id: "new", createdAtMs: 2 })];
    expect(currentSwap(list, 2000)?.id).toBe("new");
  });
});

describe("lightningStage", () => {
  it("is idle, then quoting, quoted and creating", () => {
    expect(stage({})).toEqual({ kind: "idle" });
    expect(stage({ action: "quoting" })).toEqual({ kind: "quoting" });
    const quote = { feeSats: 56, invoiceSats: 2056 };
    expect(stage({ quote })).toEqual({ kind: "quoted", ...quote });
    expect(stage({ quote, action: "creating" })).toEqual({ kind: "creating" });
  });

  it("shows the invoice of a live swap", () => {
    for (const outcome of ["accepted", "funding", "open"]) {
      expect(stage({ swap: swap({ outcome }) })).toEqual({
        kind: "invoice",
        bolt11: BOLT11,
        invoiceSats: 2056,
        feeSats: 56,
        expiresAtMs: nowMs + 60_000,
      });
    }
  });

  it("never shows an invoice that is missing or not the quoted amount", () => {
    const failed = { kind: "failed", error: "The invoice does not match the quote" };
    expect(stage({ swap: swap({ invoiceSats: 9999 }) })).toEqual(failed);
    expect(stage({ swap: swap({ bolt11: null }) })).toEqual(failed);
  });

  it("expires an unpaid invoice, unless a new one is being created", () => {
    const old = swap({ expiresAtMs: nowMs });
    expect(stage({ swap: old })).toEqual({ kind: "invoice-expired" });
    expect(stage({ swap: old, action: "creating" })).toEqual({ kind: "creating" });
  });

  it("never says that a swap it cannot follow was not paid", () => {
    const refundAtMs = nowMs + 1;
    const lost = swap({ outcome: UNKNOWN, refundAtMs });
    // Not the old QR either, though the invoice has not expired.
    expect(stage({ swap: lost })).toEqual({ kind: "unknown", refundAtMs });
    expect(stage({ swap: { ...lost, refundAtMs: nowMs } })).toEqual({
      kind: "unknown",
      refundAtMs: null,
    });
    expect(isLiveSwap(lost, nowMs)).toBe(false);
    expect(stage({ swap: lost, action: "creating" })).toEqual({ kind: "creating" });
    expect(stage({ swap: lost, walletSats: 2000 })).toEqual({ kind: "claimed" });
    expect(currentSwap([lost, swap({ id: "new", createdAtMs: 1 })], 2000)?.id).toBe("new");
  });

  it("follows a paid swap, past the invoice expiry too", () => {
    const expiresAtMs = nowMs - 1;
    expect(stage({ swap: swap({ outcome: "funded", expiresAtMs }) })).toEqual({
      kind: "settling",
    });
    expect(stage({ swap: swap({ outcome: "claimed", expiresAtMs }) })).toEqual({
      kind: "claimed",
    });
  });

  it("is claimed when the wallet holds the amount and no swap is live", () => {
    expect(stage({ walletSats: 2000 })).toEqual({ kind: "claimed" });
    expect(stage({ walletSats: 2000, swap: swap({ outcome: "lapsed" }) })).toEqual({
      kind: "claimed",
    });
    expect(stage({ walletSats: 2000, swap: swap() }).kind).toBe("invoice");
    expect(stage({ walletSats: 1999 })).toEqual({ kind: "idle" });
    expect(stage({ walletSats: null })).toEqual({ kind: "idle" });
  });

  it("reports ended swaps", () => {
    const ended = [
      "lapsed",
      "failed",
      "refunded",
      "cancelled",
      "cancelling",
      "refunding",
      "needs_recovery",
    ];
    for (const outcome of ended) {
      expect(stage({ swap: swap({ outcome }) }).kind).toBe("failed");
    }
    expect(stage({ swap: swap({ outcome: "lapsed" }) })).toEqual({
      kind: "failed",
      error: "The Lightning payment was not completed; your Lightning wallet refunds it.",
    });
    expect(stage({ swap: swap({ outcome: "failed", failure: "boom" }) })).toEqual({
      kind: "failed",
      error: "boom",
    });
  });

  it("orders forwarded, forwarding, refused, failed above the swap", () => {
    const all = {
      forward: { txid: "t" },
      action: "forwarding" as const,
      refusal: "insufficient" as const,
      error: "nope",
      swap: swap({ outcome: "claimed" }),
    };
    expect(stage(all)).toEqual({ kind: "forwarded", txid: "t" });
    expect(stage({ ...all, forward: null })).toEqual({ kind: "forwarding" });
    expect(stage({ ...all, forward: null, action: "none" })).toEqual({
      kind: "refused",
      reason: "insufficient",
    });
    expect(stage({ ...all, forward: null, action: "none", refusal: null })).toEqual({
      kind: "failed",
      error: "nope",
    });
  });
});

describe("lightningActivity", () => {
  it("keeps the page on a running payment or waiting funds only", () => {
    expect(lightningActivity({ kind: "claimed" })).toBe("funds-waiting");
    expect(lightningActivity(stage({ swap: swap() }))).toBe("active");
    expect(lightningActivity({ kind: "settling" })).toBe("active");
    expect(lightningActivity({ kind: "forwarding" })).toBe("active");
    expect(lightningActivity({ kind: "invoice-expired" })).toBe("none");
    expect(lightningActivity({ kind: "forwarded", txid: "t" })).toBe("active");
    expect(lightningActivity({ kind: "unknown", refundAtMs: 1 })).toBe("active");
    expect(lightningActivity({ kind: "unknown", refundAtMs: null })).toBe("none");
    expect(lightningActivity({ kind: "idle" })).toBe("none");
  });
});
