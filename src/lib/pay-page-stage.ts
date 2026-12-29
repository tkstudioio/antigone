import type { ReceiptKeySource } from "@/lib/checkout-key";
import { CLAIM_AT_TOLERANCE_SEC } from "@/lib/contract/verify";
import type { LinkPinState } from "@/lib/link-pin";
import type { PaymentStatus, SeenCoin } from "@/lib/payment-status";
import { PRICE_NOT_PAYABLE_MESSAGE, RATE_UNAVAILABLE_MESSAGE } from "@/lib/rate/messages";

/** Where the browser's own verification of the contract stands. */
export type VerificationState =
  | { kind: "idle" } // not started (no key or no contract)
  | { kind: "pending" }
  | { kind: "ok" }
  | { kind: "mismatch"; mismatches: string[] }
  | { kind: "error" }; // threw, or ok:false with no mismatches

/** What the single pay page (`/pay/<id>`) shows. */
export type PayPageStage =
  | { kind: "loading" }
  | { kind: "error"; reason: "not-found" | "unreachable" | "cannot-verify" }
  | { kind: "storage" } // fresh payment, storage not writable: never register
  | { kind: "arbiter" }
  | { kind: "start" } // created, no contract, not expired: "Pay now" (a click registers)
  | { kind: "registering" } // the click's registration is running
  | { kind: "register-failed"; final: boolean } // final: refused (409), the link is dead
  | { kind: "expired" }
  | { kind: "lightning-late" } // the window ended while a Lightning payment is under way
  | { kind: "incomplete" } // without the whole link the order cannot be read or checked: never paid
  | { kind: "altered" } // not the order the link was made for: nothing is registered or paid
  | { kind: "swapped" } // the gateway shows another contract than the one verified here (or none)
  | { kind: "already-paid" } // reported unpaid, but the money came and moved on: never a QR
  | { kind: "arriving" } // this browser sees the whole amount, the gateway has not counted it yet
  | { kind: "locked"; unpaid: boolean } // contract exists, no key of this payment here
  | { kind: "wrong-key" } // a typed code that is not this payment's
  | { kind: "verifying" }
  | { kind: "blocked"; mismatches: string[] }
  | { kind: "unverifiable" }
  | { kind: "pay"; remainingMs: number } // verified, unpaid: QR + expiry bar
  | { kind: "pay-blocked" } // no local record and a stale claimAt
  | { kind: "underpaid" } // no QR; management section below if verified
  | { kind: "unconfirmed" } // the whole amount arrived but does not count (yet); like underpaid
  | { kind: "stranded" } // reported unpaid, but the money came and was put on-chain: never a QR
  | { kind: "manage" }; // verified, a coin exists or the payment moved on

export function payPageStage(input: {
  /** "altered": the gateway itself refuses the payment, its record was changed (409). */
  viewError: "not-found" | "unreachable" | "altered" | null;
  /** Gateway config or operator info failed. */
  depsError: boolean;
  /** View, gateway, operator and local storage all at hand. */
  loaded: boolean;
  status: PaymentStatus;
  /** The order's amount: the VERIFIED one when verified, else the view's. */
  amount: number;
  paidAmount: number | null;
  /**
   * The funded coin THIS browser found at the verified scripts, null when none or not read yet. It
   * overrules a gateway that reports the payment unpaid: no QR, and the buyer's actions show.
   */
  coin: SeenCoin | null;
  /** The read behind `coin` and `everFunded`: a QR needs it done, its last attempt included. */
  coinRead: "pending" | "failed" | "ok";
  /** A funded coin was at the verified scripts at some time, spent or not. */
  everFunded: boolean;
  /** The buyer's money was put on-chain and no other coin of it is left (`strandedOf`, `coin` null). */
  stranded: boolean;
  /** The gateway shows another contract than the one this browser verified and kept (`isSwapped`). */
  swapped: boolean;
  /**
   * The gateway gave only the limited view: no link's token and no buyer's key here. `codeTried`: a receipt
   * code was typed, and it is not this payment's. Null with a full view.
   */
  limited: { codeTried: boolean } | null;
  /** The links this browser has against the order the gateway shows (`checkLinkPin`). */
  linkPin: LinkPinState;
  expiresAtMs: number;
  nowMs: number;
  hasContract: boolean;
  storageWritable: boolean;
  arbiterTrusted: boolean;
  /** The customer clicked "Pay now" in this page. */
  registerStarted: boolean;
  /** The registration failed: "final" when the gateway refused it (409), else retryable. */
  registerFailed: false | "retry" | "final";
  key: { source: ReceiptKeySource; ours: boolean } | null;
  /** The key comes from a receipt link (`codeOfHash`), not from this browser or the buyer's typing. */
  keyFromLink: boolean;
  /** A `pay:<id>` record exists for the key in use. */
  hasLocalRecord: boolean;
  verification: VerificationState;
  /**
   * False when the rate of a payment priced in a currency does not verify (`checkRate`): no money is
   * asked for. Every stage with money in it is as with a good one.
   */
  rateOk: boolean;
  /**
   * Unix seconds when the contract was registered: this browser's record, or without one what the
   * verified `claimAt` implies (`claimAt` − the published dispute window).
   */
  registeredAtSec: number | null;
  payWindowSec: number;
  /** `useLightningPayment().activity`: anything but "none" must not read as a dead link. */
  lightning: "none" | "active" | "funds-waiting";
}): PayPageStage {
  if (input.viewError === "altered") return { kind: "altered" };
  if (input.viewError) return { kind: "error", reason: input.viewError };
  if (input.limited) {
    // Nobody registered: only the link can start it. Else the receipt code opens it.
    if (input.status === "created") return { kind: "incomplete" };
    if (input.limited.codeTried) return { kind: "wrong-key" };
    return { kind: "locked", unpaid: input.status === "awaiting_payment" };
  }
  if (input.depsError) return { kind: "error", reason: "cannot-verify" };
  if (!input.loaded) return { kind: "loading" };
  if (input.swapped) return { kind: "swapped" };
  if (input.linkPin === "mismatch") return { kind: "altered" };
  if (!input.arbiterTrusted) return { kind: "arbiter" };

  // Fail closed: a clock or expiry that is not a number counts as expired.
  const pastExpiry =
    !Number.isFinite(input.expiresAtMs) ||
    !Number.isFinite(input.nowMs) ||
    input.nowMs >= input.expiresAtMs;

  if (!input.hasContract) {
    if (input.status === "expired" || pastExpiry) return { kind: "expired" };
    if (input.linkPin === "none") return { kind: "incomplete" };
    if (!input.storageWritable) return { kind: "storage" };
    if (input.registerFailed) {
      return { kind: "register-failed", final: input.registerFailed === "final" };
    }
    return input.registerStarted ? { kind: "registering" } : { kind: "start" };
  }

  if (!input.key || !input.key.ours) {
    if (input.key?.source === "code") return { kind: "wrong-key" };
    return {
      kind: "locked",
      unpaid: input.status === "awaiting_payment" && input.paidAmount === null,
    };
  }

  const v = input.verification;
  if (v.kind === "pending" || v.kind === "idle") return { kind: "verifying" };
  if (v.kind === "mismatch") return { kind: "blocked", mismatches: v.mismatches };
  if (v.kind === "error") return { kind: "unverifiable" };

  const badRate: PayPageStage = { kind: "blocked", mismatches: ["rate"] };
  // Verified and no coin yet: a Lightning payment under way keeps the page alive.
  const expired: PayPageStage =
    input.lightning === "none"
      ? { kind: "expired" }
      : input.rateOk
        ? { kind: "lightning-late" }
        : badRate;

  const resting = input.status === "awaiting_payment" || input.status === "expired";
  if (resting && input.coin?.at === "disputed") return { kind: "manage" };
  // Before "arrived, wait" and "already paid": neither waiting nor the merchant alone solves this.
  if (resting && input.stranded) return { kind: "stranded" };
  const paid = input.paidAmount ?? input.coin?.value ?? null;
  if (paid !== null && resting) {
    if (paid < input.amount) return { kind: "underpaid" };
    // The whole amount, and still unpaid. In its first minutes the gateway just has not looked yet;
    // later it arrived about to expire, or with a token attached, or the gateway does not say so.
    const since = input.coin?.sinceMs;
    const justArrived =
      input.paidAmount === null && since !== undefined && input.nowMs - since < ARRIVING_MS;
    return { kind: justArrived ? "arriving" : "unconfirmed" };
  }
  if (resting && input.everFunded) return { kind: "already-paid" };

  if (input.status === "awaiting_payment") {
    if (pastExpiry) return expired;
    // An unpaid contract was registered within the pay window of now: later, part of the protection
    // is gone, and a gateway still asking for money is not believed. With this browser's own record
    // the link is simply over (a late coin is still looked for); without one `claimAt` is only the
    // gateway's word, so an old start may also mean a shorter protection than published.
    if (!isFreshRegistration(input))
      return input.hasLocalRecord ? expired : { kind: "pay-blocked" };
    // Nothing here says which order this must be: the receipt code opens it, but does not pay it.
    if (input.linkPin === "none") return { kind: "incomplete" };
    // Whoever sent the link may hold the code too, and with it the refunds: a link never asks for money.
    if (input.keyFromLink) return { kind: "locked", unpaid: true };
    // Never ask for money without having just looked whether it is already there.
    if (input.coinRead === "pending") return { kind: "verifying" };
    if (input.coinRead === "failed") return { kind: "unverifiable" };
    if (!input.rateOk) return badRate;
    return { kind: "pay", remainingMs: input.expiresAtMs - input.nowMs };
  }

  if (input.status === "expired") return expired;
  return { kind: "manage" };
}

/**
 * Whether the pay page says why its ticket is in sats, the rate being bad: in every stage with a ticket.
 * Not beside the headline that names the rate, nor on the receipt, which has its own warning.
 */
export function showsRateWarning(stage: PayPageStage, badRate: boolean): boolean {
  if (!badRate) return false;
  if (stage.kind === "blocked") return !stage.mismatches.includes("rate");
  return !["loading", "error", "altered", "manage"].includes(stage.kind);
}

/** How long a coin only this browser sees is "on its way" rather than a problem. */
export const ARRIVING_MS = 5 * 60_000;

/** Whether a payment may still be asked for: registered at most a pay window ago (and the tolerance). */
export function isFreshRegistration(input: {
  registeredAtSec: number | null;
  payWindowSec: number;
  nowMs: number;
}): boolean {
  const { registeredAtSec, payWindowSec, nowMs } = input;
  return (
    registeredAtSec !== null &&
    Number.isFinite(registeredAtSec) &&
    Number.isFinite(payWindowSec) &&
    nowMs / 1000 <= registeredAtSec + payWindowSec + CLAIM_AT_TOLERANCE_SEC
  );
}

/** Time left of the checkout TTL: `fraction` (0..1) for a progress bar and a `m:ss` / `h:mm:ss` label. */
export function expiryProgress(
  expiresAtMs: number,
  ttlSec: number,
  nowMs: number
): { fraction: number; label: string } {
  const remainingSec = Math.max(0, Math.ceil((expiresAtMs - nowMs) / 1000));
  const fraction =
    Number.isFinite(ttlSec) && ttlSec > 0 ? Math.min(1, Math.max(0, remainingSec / ttlSec)) : 0;
  const h = Math.floor(remainingSec / 3600);
  const m = Math.floor((remainingSec % 3600) / 60);
  const ss = String(remainingSec % 60).padStart(2, "0");
  const label = h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
  return { fraction, label };
}

/**
 * How a failed "Pay now" registration ends: "final" when the gateway refused it (409: another
 * contract version, a changed dust, payout settings it cannot verify) or the link already expired
 * on the server (410: this browser's clock may run behind), else "retry".
 */
export function registerFailure(error: unknown): "retry" | "final" {
  const status = error instanceof Error && "status" in error ? error.status : null;
  return status === 409 || status === 410 ? "final" : "retry";
}

/**
 * What a failed registration can say about the exchange rate of a priced payment: that there is none
 * right now, or the server's own sentence for a price that today's rate cannot pay. Else null.
 */
export function registerNote(error: unknown): string | null {
  if (!(error instanceof Error) || !("status" in error)) return null;
  const { status, message } = error;
  if (status === 503 && message.startsWith(RATE_UNAVAILABLE_MESSAGE)) {
    return RATE_UNAVAILABLE_MESSAGE;
  }
  return status === 409 && message === PRICE_NOT_PAYABLE_MESSAGE ? message : null;
}
