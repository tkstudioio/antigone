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

/**
 * Whether the pay page (after payment) acts on the buyer's coin (release, renew): while the
 * payment is unpaid (`awaiting_payment`, or `expired` with an underpaid coin) or `paid`. Once
 * released, refunded, resolved or in dispute there is nothing for the buyer key to sign.
 */
export function receiptActsOnCoin(status: PaymentStatus, paidAmount: number | null): boolean {
  if (status === "expired") return paidAmount !== null;
  return status === "awaiting_payment" || status === "paid";
}
