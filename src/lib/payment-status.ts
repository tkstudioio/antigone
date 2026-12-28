// The payment status machine (docs/lifecycle.md). Pure: the compare-and-set that applies a
// transition lives in `src/lib/backend/mutations-sync.ts` (`transition`).

export const PAYMENT_STATUSES = [
  "created",
  "awaiting_payment",
  "paid",
  "released",
  "refunded",
  "disputed",
  "resolved",
  "expired",
] as const;

export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

/**
 * Every allowed move. `expired → paid` is a late payment (the contract does not care about the
 * checkout TTL, Review Focus 3). An underpaid coin (funded for the contract, short of `amount`)
 * leaves the payment unpaid, yet money can still move: a merchant `refund` or a `claim` after T
 * takes `awaiting_payment` / `expired` to `refunded` / `released` (R-P2-27), and the buyer's
 * `dispute`, which the contract allows on any funded coin, to `disputed`. `released`, `refunded`
 * and `resolved` are terminal.
 */
export const ALLOWED: Record<PaymentStatus, readonly PaymentStatus[]> = {
  created: ["awaiting_payment", "expired"],
  awaiting_payment: ["paid", "expired", "refunded", "released", "disputed"],
  expired: ["paid", "refunded", "released", "disputed"],
  paid: ["released", "refunded", "disputed"],
  disputed: ["resolved", "refunded"],
  released: [],
  refunded: [],
  resolved: [],
};

export function canTransition(from: PaymentStatus, to: PaymentStatus): boolean {
  return ALLOWED[from].includes(to);
}

/** Where the buyer's browser found the payment's coin on the network. */
export type SeenCoin = {
  at: "open" | "disputed";
  value: number;
  /** When it reached the network (ms), to tell "just arrived" from "still not counted". */
  sinceMs?: number;
};

export const SETTLED: readonly PaymentStatus[] = ["released", "refunded", "resolved"];

/**
 * The status the buyer's page shows: the gateway's, except that a coin this browser found in the
 * disputed contract is under review whatever the gateway says (a settled status is kept: an extra
 * coin may be in review after the payment itself ended; the page then says what the network shows).
 */
export function shownStatus(status: PaymentStatus, coin: SeenCoin | null): PaymentStatus {
  return coin?.at === "disputed" && !SETTLED.includes(status) ? "disputed" : status;
}

/**
 * True when the gateway reports the payment over, or under review, while the network still shows its
 * coin in the open contract: the buyer can still act on it, so the page says so.
 */
export function coinContradicts(status: PaymentStatus, coin: SeenCoin | null): boolean {
  return coin?.at === "open" && (status === "disputed" || SETTLED.includes(status));
}
