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
 * takes `awaiting_payment` / `expired` to `refunded` / `released` (R-P2-27). `released`,
 * `refunded` and `resolved` are terminal.
 */
export const ALLOWED: Record<PaymentStatus, readonly PaymentStatus[]> = {
  created: ["awaiting_payment", "expired"],
  awaiting_payment: ["paid", "expired", "refunded", "released"],
  expired: ["paid", "refunded", "released"],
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
 * Whether the receipt acts on the buyer's coin (release, renew): while the payment is unpaid
 * (`awaiting_payment`, or `expired` with an underpaid coin) or `paid`. Once released, refunded,
 * resolved or in dispute there is nothing for the receipt key to sign.
 */
export function receiptActsOnCoin(status: PaymentStatus, paidAmount: number | null): boolean {
  if (status === "expired") return paidAmount !== null;
  return status === "awaiting_payment" || status === "paid";
}

/**
 * What the receipt offers before any coin exists: `pay` (the verified QR, `awaiting_payment` with
 * no coin seen), `expired` (`expired` without a coin, or `created` past `expiresAt`: do not pay),
 * or null (a coin exists or the payment moved on: nothing to pay).
 */
export function receiptPayStage(
  status: PaymentStatus,
  paidAmount: number | null,
  pastExpiry: boolean
): "pay" | "expired" | null {
  if (paidAmount !== null) return null;
  if (status === "awaiting_payment") return "pay";
  if (status === "expired" || (status === "created" && pastExpiry)) return "expired";
  return null;
}
