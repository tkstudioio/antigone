import type { ReceiptKeySource } from "@/lib/checkout-key";
import { CLAIM_AT_TOLERANCE_SEC } from "@/lib/contract/verify";
import type { PaymentStatus, SeenCoin } from "@/lib/payment-status";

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
  | { kind: "locked"; unpaid: boolean } // contract exists, no key of this payment here
  | { kind: "wrong-key" } // a typed code that is not this payment's
  | { kind: "verifying" }
  | { kind: "blocked"; mismatches: string[] }
  | { kind: "unverifiable" }
  | { kind: "pay"; remainingMs: number } // verified, unpaid: QR + expiry bar
  | { kind: "pay-blocked" } // no local record and a stale claimAt
  | { kind: "underpaid" } // no QR; management section below if verified
  | { kind: "unconfirmed" } // the whole amount arrived but does not count (yet); like underpaid
  | { kind: "manage" }; // verified, a coin exists or the payment moved on

export function payPageStage(input: {
  viewError: "not-found" | "unreachable" | null;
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
  /** A `pay:<id>` record exists for the key in use. */
  hasLocalRecord: boolean;
  verification: VerificationState;
  /** The VERIFIED params' `claimAt` when verified, else the view's. Unix seconds. */
  claimAtSec: number | null;
  disputeWindowSec: number;
  payWindowSec: number;
  /** `useLightningPayment().activity`: anything but "none" must not read as a dead link. */
  lightning: "none" | "active" | "funds-waiting";
}): PayPageStage {
  if (input.viewError) return { kind: "error", reason: input.viewError };
  if (input.depsError) return { kind: "error", reason: "cannot-verify" };
  if (!input.loaded) return { kind: "loading" };
  if (!input.arbiterTrusted) return { kind: "arbiter" };

  // Fail closed: a clock or expiry that is not a number counts as expired.
  const pastExpiry =
    !Number.isFinite(input.expiresAtMs) ||
    !Number.isFinite(input.nowMs) ||
    input.nowMs >= input.expiresAtMs;

  if (!input.hasContract) {
    if (input.status === "expired" || pastExpiry) return { kind: "expired" };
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

  // Verified and no coin yet: a Lightning payment under way keeps the page alive.
  const expired: PayPageStage = { kind: input.lightning === "none" ? "expired" : "lightning-late" };

  const resting = input.status === "awaiting_payment" || input.status === "expired";
  if (resting && input.coin?.at === "disputed") return { kind: "manage" };
  const paid = input.paidAmount ?? input.coin?.value ?? null;
  if (paid !== null && resting) {
    // The whole amount, and still unpaid: it arrived about to expire, or with a token attached, or
    // the gateway has not seen it yet (or does not say so).
    return { kind: paid >= input.amount ? "unconfirmed" : "underpaid" };
  }

  if (input.status === "awaiting_payment") {
    if (pastExpiry) return expired;
    if (!input.hasLocalRecord) {
      // Without this browser's own record `claimAt` is only the gateway's word: an unpaid contract was
      // registered within the pay window of now, so an older start means a shorter dispute window
      // than published.
      const { claimAtSec, disputeWindowSec, payWindowSec } = input;
      const earliest = input.nowMs / 1000 - payWindowSec - CLAIM_AT_TOLERANCE_SEC;
      if (
        claimAtSec === null ||
        !Number.isFinite(claimAtSec) ||
        !Number.isFinite(disputeWindowSec) ||
        !Number.isFinite(payWindowSec) ||
        claimAtSec - disputeWindowSec < earliest
      ) {
        return { kind: "pay-blocked" };
      }
    }
    return { kind: "pay", remainingMs: input.expiresAtMs - input.nowMs };
  }

  if (input.status === "expired") return expired;
  return { kind: "manage" };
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
