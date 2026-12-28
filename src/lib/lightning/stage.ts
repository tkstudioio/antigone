import type { Swap } from "@arkade-os/swap";

import { invoiceSats, type ForwardRefusal } from "@/lib/lightning/guards";

/** A Lightning receive swap as the pay page needs it: sats and milliseconds. */
export type LnSwap = {
  id: string;
  /** The package's `Outcome`. */
  outcome: string;
  bolt11: string | null;
  /** What the buyer wallet receives. */
  takeSats: number;
  /** What the Lightning payer pays. */
  invoiceSats: number;
  feeSats: number;
  expiresAtMs: number;
  createdAtMs: number;
  failure: string | null;
};

export type LightningRefusalReason = "fee" | "unavailable" | ForwardRefusal | "insufficient";

/** A quote or a swap this browser will not take. Nothing was created. */
export class LightningRefused extends Error {
  constructor(readonly reason: "fee" | "unavailable") {
    super(reason === "fee" ? "The Lightning fee is too high" : "Lightning is not available now");
    this.name = "LightningRefused";
  }
}

export type LightningStage =
  | { kind: "idle" }
  | { kind: "quoting" }
  | { kind: "quoted"; feeSats: number; invoiceSats: number }
  | { kind: "creating" }
  | { kind: "invoice"; bolt11: string; invoiceSats: number; feeSats: number; expiresAtMs: number }
  | { kind: "settling" }
  | { kind: "claimed" }
  | { kind: "forwarding" }
  | { kind: "forwarded"; txid: string }
  | { kind: "invoice-expired" }
  | { kind: "refused"; reason: LightningRefusalReason }
  | { kind: "failed"; error: string };

/**
 * Whether the client could not resume a stored swap: it only warns, and answers the bare record. Such a
 * swap is never collected here. Only for the outcomes a client gives as it opens.
 */
export const notResumed = (outcome: string) => ["accepted", "funding"].includes(outcome);

/**
 * Until when a stored receive may have been paid without this page knowing, for each tab: after that the
 * payer should have the money back. Null when there is none. The Lightning tab shows the live one
 * (`liveId`) itself; beside the Arkade QR it counts too.
 */
export function maybePaidUntil(
  records: { id: string; state?: string; refundLocktime?: number }[],
  liveId: string | null,
  nowMs: number
): { arkade: number | null; lightning: number | null } {
  const open = records
    .filter((r) => r.state !== "claimed" && r.state !== "settled")
    .map((r) => ({ id: `rfq:${r.id}`, untilMs: (r.refundLocktime ?? 0) * 1000 }))
    .filter(({ untilMs }) => untilMs > nowMs);
  const last = (swaps: typeof open) =>
    swaps.length ? Math.max(...swaps.map(({ untilMs }) => untilMs)) : null;
  return { arkade: last(open), lightning: last(open.filter(({ id }) => id !== liveId)) };
}

export function toLnSwap(swap: Swap): LnSwap {
  return {
    id: swap.id,
    outcome: swap.outcome,
    bolt11: swap.artifact?.kind === "invoice" ? swap.artifact.bolt11 : null,
    takeSats: Number(swap.take.amount),
    invoiceSats: Number(swap.give.amount),
    feeSats: Number(swap.fee.amount),
    expiresAtMs: swap.expiresAt * 1000,
    createdAtMs: swap.createdAt * 1000,
    failure: swap.failure ?? null,
  };
}

const PAID = ["funded", "claimed"];
const UNPAID = ["accepted", "funding", "open"];
const ENDED = [
  "lapsed",
  "failed",
  "refunded",
  "cancelled",
  "cancelling",
  "refunding",
  "needs_recovery",
];

/** The swap to show for `amount`: a paid one, else an unpaid one, else any; the newest of each. */
export function currentSwap(swaps: LnSwap[], amount: number): LnSwap | null {
  const mine = swaps
    .filter((swap) => swap.takeSats === amount)
    .sort((a, b) => b.createdAtMs - a.createdAtMs);
  return (
    mine.find((swap) => PAID.includes(swap.outcome)) ??
    mine.find((swap) => UNPAID.includes(swap.outcome)) ??
    mine[0] ??
    null
  );
}

/** Whether the swap can still move: paid, or an invoice that has not expired. */
export function isLiveSwap(swap: LnSwap | null, nowMs: number): boolean {
  if (!swap) return false;
  return PAID.includes(swap.outcome) || (UNPAID.includes(swap.outcome) && nowMs < swap.expiresAtMs);
}

export function lightningStage(input: {
  action: "none" | "quoting" | "creating" | "forwarding";
  quote: { feeSats: number; invoiceSats: number } | null;
  error: string | null;
  refusal: LightningRefusalReason | null;
  swap: LnSwap | null;
  forward: { txid: string } | null;
  walletSats: number | null;
  amount: number;
  nowMs: number;
}): LightningStage {
  const { action, quote, error, refusal, swap, forward, walletSats, amount, nowMs } = input;
  if (forward) return { kind: "forwarded", txid: forward.txid };
  if (action === "forwarding") return { kind: "forwarding" };
  if (refusal) return { kind: "refused", reason: refusal };
  if (error) return { kind: "failed", error };

  const live = isLiveSwap(swap, nowMs);
  // Funds already in the buyer wallet (also from another device) win over a dead swap.
  if (swap?.outcome === "claimed" || (!live && walletSats !== null && walletSats >= amount)) {
    return { kind: "claimed" };
  }
  if (swap?.outcome === "funded") return { kind: "settling" };
  if (swap && live) {
    const { bolt11, invoiceSats: sats, feeSats, expiresAtMs } = swap;
    if (!bolt11 || invoiceSats(bolt11) !== sats) {
      return { kind: "failed", error: "The invoice does not match the quote" };
    }
    return { kind: "invoice", bolt11, invoiceSats: sats, feeSats, expiresAtMs };
  }
  // A new attempt replaces a dead swap on screen at once.
  if (action === "creating") return { kind: "creating" };
  if (swap && UNPAID.includes(swap.outcome)) return { kind: "invoice-expired" };
  if (swap && ENDED.includes(swap.outcome)) {
    const message =
      swap.outcome === "lapsed"
        ? "The Lightning payment was not completed; your Lightning wallet refunds it."
        : (swap.failure ?? "The Lightning swap failed");
    return { kind: "failed", error: message };
  }
  if (action === "quoting") return { kind: "quoting" };
  if (quote) return { kind: "quoted", feeSats: quote.feeSats, invoiceSats: quote.invoiceSats };
  return { kind: "idle" };
}

/** What the pay page must keep on screen after its own window ends. */
export function lightningActivity(stage: LightningStage): "none" | "active" | "funds-waiting" {
  if (stage.kind === "claimed") return "funds-waiting";
  // "forwarded" too: sent but not yet seen by the watcher, the page must not read as expired.
  if (["invoice", "settling", "forwarding", "forwarded"].includes(stage.kind)) return "active";
  return "none";
}
