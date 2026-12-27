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
 * What the top of the receipt says, by state, in the buyer's words; null while the payment is `paid`
 * (the receipt itself says it). Pure: dates and the clock are inputs.
 */
export function receiptHeroText(input: {
  status: string;
  amount: number;
  merchant: string;
  arbitrateByMs: number | null;
  refundedAmount: number | null;
  nowMs: number;
}): ReceiptHeroText | null {
  const { status, merchant, nowMs } = input;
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
        line: `${formatPrice(input.refundedAmount ?? input.amount)} is back with you`,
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
      return { title: "Payment", line: `${formatPrice(input.amount)}`, hint: null };
  }
}

/** The buyer can report a problem only while the payment is protected. */
export function canActOnOrder(status: string, claimAtMs: number | null, nowMs: number): boolean {
  return status === "paid" && claimAtMs !== null && claimAtMs > nowMs;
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
