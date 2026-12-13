import type { CheckoutKeyRecord, ReceiptKeySource } from "@/lib/checkout-key";
import { CLAIM_AT_TOLERANCE_SEC } from "@/lib/contract/verify";
import { receiptPayStage, type PaymentStatus } from "@/lib/payment-status";

/**
 * What the receipt shows where the payment QR would go, once the contract is verified:
 * - `save-code` / `save-link`: the key comes from this browser's checkout record, which still
 *   holds the receipt code (legacy: the private key). The buyer has not proved they saved it, so
 *   the same hard gate as the checkout (`ReceiptCodeStep`, legacy `ReceiptLinkStep`) comes first.
 * - `pay`: the verified QR.
 * - `blocked`: no checkout record in this browser, and the contract's dispute window starts
 *   earlier than any checkout still open could have been registered (`claimAt − disputeWindow <
 *   now − checkoutTtl − tolerance`). Only the gateway vouches for that `claimAt`: no QR.
 * - `expired`: do not pay.
 * - null: a coin exists or the payment moved on (nothing to pay).
 */
export type ReceiptPayGate = "save-code" | "save-link" | "pay" | "blocked" | "expired" | null;

export function receiptPayGate(input: {
  /** Where the receipt key came from (`pickReceiptKey`). */
  source: ReceiptKeySource | null;
  /** This browser's checkout record for the receipt key, or null. */
  record: CheckoutKeyRecord | null;
  status: PaymentStatus;
  paidAmount: number | null;
  pastExpiry: boolean;
  /** The contract's `claimAt`, unix seconds (null when unknown). */
  claimAt: number | null;
  disputeWindowSec: number;
  checkoutTtlSec: number;
  /** This browser's clock, unix seconds. */
  nowSec: number;
}): ReceiptPayGate {
  const stage = receiptPayStage(input.status, input.paidAmount, input.pastExpiry);
  if (stage !== "pay") return stage;
  const { source, record } = input;
  if (source === "local" && record?.code) return "save-code";
  if (source === "local" && record?.privateKey) return "save-link";
  if (!record) {
    const earliest = input.nowSec - input.checkoutTtlSec - CLAIM_AT_TOLERANCE_SEC;
    if (input.claimAt === null || input.claimAt - input.disputeWindowSec < earliest) {
      return "blocked";
    }
  }
  return "pay";
}
