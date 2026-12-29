import { amountText, type AmountUnit } from "@/lib/amount-unit";
import type { Price } from "@/lib/rate/money";
import { formatPrice } from "@/lib/utils";

/** "Dec 26, 2026, 3:04 PM": the one date format of the buyer's page. */
export function formatWhen(ms: number): string {
  return new Date(ms).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });
}

/**
 * "6 days left", "5 hours left", "12 minutes left" until `untilMs`; null once it has passed (or
 * for a date that is not a number).
 */
export function timeLeftLabel(untilMs: number, nowMs: number): string | null {
  if (!Number.isFinite(untilMs) || !Number.isFinite(nowMs)) return null;
  const seconds = Math.floor((untilMs - nowMs) / 1000);
  if (seconds <= 0) return null;
  const unit = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  const days = Math.floor(seconds / 86_400);
  if (days > 0) return `${unit(days, "day")} left`;
  const hours = Math.floor(seconds / 3_600);
  if (hours > 0) return `${unit(hours, "hour")} left`;
  return `${unit(Math.max(1, Math.floor(seconds / 60)), "minute")} left`;
}

export type ReceiptHeroText = {
  title: string;
  /** The plain sentence under the title. */
  line: string;
  /** A relative hint ("6 days left"), when there is a deadline. */
  hint: string | null;
};

/**
 * What the top of the receipt says, by state, in the buyer's words; null while the payment is simply
 * `paid` (the receipt itself says it). Pure: dates and the clock are inputs.
 */
export function receiptHeroText(input: {
  status: string;
  amount: number;
  /** A payment priced in a currency, and the unit its total reads in. */
  price?: Price | null;
  unit?: AmountUnit;
  merchant: string;
  arbitrateByMs: number | null;
  refundedAmount: number | null;
  /** The payment's only coin was put on-chain: no date or reviewer applies to it any more. */
  stranded?: boolean;
  nowMs: number;
}): ReceiptHeroText | null {
  const { status, merchant, nowMs } = input;
  const total = () =>
    amountText({
      price: input.price ?? null,
      amount: input.amount,
      unit: input.unit ?? "currency",
    });
  if (input.stranded && (status === "paid" || status === "disputed")) {
    return {
      title: "Needs you and the merchant",
      line: `This payment left the network it was made on: contact ${merchant}`,
      hint: null,
    };
  }
  switch (status) {
    case "paid":
      return null;
    case "released":
      return {
        title: "Completed",
        line: `${merchant} has been paid`,
        hint: null,
      };
    case "disputed": {
      const by = input.arbitrateByMs;
      return {
        title: "Under review",
        line:
          by === null
            ? "An independent reviewer is looking into it"
            : `An independent reviewer decides by ${formatWhen(by)}`,
        hint: by === null ? null : timeLeftLabel(by, nowMs),
      };
    }
    case "refunded":
      return {
        title: "Refunded",
        // The whole payment reads like its total; any other figure is the sats that moved.
        line: `${
          input.refundedAmount === null || input.refundedAmount === input.amount
            ? total()
            : formatPrice(input.refundedAmount)
        } is back with you`,
        hint: null,
      };
    case "resolved":
      return {
        title: "Resolved",
        line:
          input.refundedAmount !== null && input.refundedAmount > 0
            ? `The reviewer decided: ${formatPrice(input.refundedAmount)} came back to you, the rest went to ${merchant}`
            : `The reviewer decided: ${merchant} has been paid`,
        hint: null,
      };
    default:
      return { title: "Payment", line: total(), hint: null };
  }
}

/**
 * The buyer can report a problem while a funded coin sits in the open contract
 * and the protection period runs. Decided from what this browser knows (the coin it read from the
 * network, the VERIFIED `claimAt`, its clock), never from the status the gateway reports: a gateway
 * that says "released" or "unpaid" must not hide "Report a problem".
 */
export function canActOnOrder(
  openCoin: { value: number } | null,
  claimAtMs: number,
  nowMs: number
): boolean {
  return openCoin !== null && claimAtMs > nowMs;
}

/** What "Advanced" offers: the keyless spends whose time has come (contract terms, not status). */
export function advancedActions(input: {
  openCoin: { value: number; expiresAt?: Date } | null;
  disputedCoin: { value: number; expiresAt?: Date } | null;
  claimAtMs: number;
  arbitrateByMs: number;
  renewalWindowMs: number;
  nowMs: number;
}): { settle: boolean; fallback: boolean; renew: "open" | "disputed" | null } {
  const { openCoin, disputedCoin, nowMs } = input;
  const renewable = (coin: { expiresAt?: Date } | null) =>
    Boolean(coin?.expiresAt && coin.expiresAt.getTime() - input.renewalWindowMs <= nowMs);
  return {
    settle: openCoin !== null && input.claimAtMs <= nowMs,
    fallback: disputedCoin !== null && input.arbitrateByMs <= nowMs,
    renew: renewable(openCoin) ? "open" : renewable(disputedCoin) ? "disputed" : null,
  };
}

/** The status in the buyer's words (the merchant's labels are about payouts, not orders). */
export const BUYER_STATUS_LABELS: Record<string, string> = {
  created: "Not started",
  awaiting_payment: "Waiting for payment",
  paid: "Paid",
  released: "Completed",
  refunded: "Refunded",
  disputed: "Under review",
  resolved: "Resolved",
  expired: "Expired",
};
