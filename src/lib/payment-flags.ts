import type { PaymentStatus } from "@/lib/payment-status";

// The watcher's flags on a payment (docs/lifecycle.md), stored in `payment.flag` as a sorted,
// comma-separated set ("extra_coin,swept"); null when none. Flags are never removed.

export const PAYMENT_FLAGS = [
  /** The operator swept the payment's coin's batch: recovering it needs a batch swap. */
  "swept",
  /** The payment's coin is funded for the contract but short of `amount`: the payment stays unpaid. */
  "underpaid",
  /**
   * A funded coin of the payment carries an Arkade asset, which no spend of the app routes: the SDK
   * refuses to send its release, claim, refund, dispute and verdict. Such a coin never makes the
   * payment paid.
   */
  "carries_asset",
  /**
   * The payment's coin arrived swept, or with too little time left before its batch
   * expiry (or none known): the payment stays unpaid until the coin is renewed.
   */
  "coin_at_risk",
  /**
   * A funded coin of the payment was put on-chain (a unilateral exit, which anybody can force): only
   * the merchant and the buyer together can move it, and nothing in the app does.
   */
  "unrolled",
  /** Paid by a coin created after the pay deadline (`expiresAt`): the price may be stale. */
  "late",
  /** The payment's own coin was bounced back to the buyer (renewal fees pushed it out of the band). */
  "bounced",
  /** Other funded coins sit at the payment's address (see `extraCoins`). */
  "extra_coin",
  /** A spend of the payment's coin did not match a function that moves its status. */
  "unclassified",
  /** The payment has no stored disputed script and leaves, so the watcher cannot follow it. */
  "no_watch_data",
  /** A renewal could have produced several coins of the commitment: the watcher stopped there. */
  "ambiguous_renewal",
  /**
   * The operator charged for a renewal the tick submitted, which the stock SDK cannot pay
   * (R-P2-7): the coin was not renewed. An alert: the coin must be renewed before it expires.
   */
  "renew_fee",
  /**
   * A coin of the payment is less than 12 h from its batch expiry and has not been renewed: an
   * alert, it is about to be swept.
   */
  "renew_overdue",
  /**
   * A keyless spend of one of the payment's coins never goes: its builder refused it, or it is the
   * bounce of a coin that carries an asset.
   */
  "unspendable",
  /**
   * A keyless spend of one of the payment's coins (claim, bounce, fallback) failed many runs in a
   * row. It is still retried, but a person should look.
   */
  "spend_failing",
  /**
   * The coins at the payment's address could not be read whole many runs in a row: usually somebody
   * sent it so many that reading them takes too long. Its known and unspent coins are still
   * followed where possible, but the status may lag behind and a person should look.
   */
  "unreadable",
  /**
   * The payment's stored order (merchant, amount, items, reference...) is not the one it was created with:
   * somebody changed the database. The status still follows the money; its webhook events are held.
   */
  "altered",
] as const;

export type PaymentFlag = (typeof PAYMENT_FLAGS)[number];

const KNOWN = new Set<string>(PAYMENT_FLAGS);

/** The known flags in a stored set, sorted. */
export function parseFlags(text: string | null): PaymentFlag[] {
  if (!text) return [];
  return [...new Set(text.split(","))].filter((f) => KNOWN.has(f)).sort() as PaymentFlag[];
}

/** The stored set with `flag` added (unchanged text when it is already there). */
export function addFlag(text: string | null, flag: PaymentFlag): string {
  const flags = parseFlags(text);
  if (flags.includes(flag)) return text!;
  return [...flags, flag].sort().join(",");
}

const SETTLED: readonly PaymentStatus[] = ["released", "refunded", "resolved"];

/** Flags about following a payment that is still open. */
const WHILE_OPEN: readonly PaymentFlag[] = ["spend_failing", "unreadable"];

/**
 * The flags still worth showing. Flags are never removed, but `spend_failing` is about a spend
 * being retried and `unreadable` about following the payment: once it settled, neither matters, unless
 * another coin of the buyer's is left. Where the page knows of one it says so: the admin's passes
 * "disputed" while funds are in dispute, the merchant's asks `flagText` with the extra coins it found.
 */
export function liveFlags(flags: PaymentFlag[], status: PaymentStatus): PaymentFlag[] {
  return SETTLED.includes(status) ? flags.filter((flag) => !WHILE_OPEN.includes(flag)) : flags;
}
