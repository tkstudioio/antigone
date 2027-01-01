import "server-only";

import { db, lenientDb } from "@/db";
import type { SignedActionRecord } from "@/lib/auth/verify-signed-action";
import { isPaymentId } from "@/lib/contract/payment-ref";
import { contractVersionOf } from "@/lib/contract/versions";
import {
  offerSummary,
  parseBuyerRelease,
  parseRefundOffer,
  storedPrice,
  storedRate,
  type RefundOfferSummary,
} from "@/lib/backend/query-payments";
import {
  parseItemRefunds,
  parseItems,
  type ItemRefund,
  type PaymentItem,
} from "@/lib/payment-items";
import { getSettingsRow, publicFeeAction } from "@/lib/backend/query-settings";
import {
  SIGNED_ACTION_SELECT,
  actionOf,
  toSignedActionRecord,
} from "@/lib/backend/signed-action-record";
import { config } from "@/lib/config";
import {
  PAYMENT_TERMS_SELECT,
  assertPaymentTerms,
  paymentAccessToken,
} from "@/lib/crypto/payment-seal";
import { UNREADABLE } from "@/lib/crypto/symmetric";
import { verifyPayoutAction } from "@/lib/merchant/settings";
import type { Price } from "@/lib/rate/money";
import type { Rate } from "@/lib/rate/rate";

/**
 * What `GET /api/pay/[id]` returns to whoever has only the payment id: enough to say what the link is about,
 * nothing of the order. Every id is in a copy of the database.
 */
export type LimitedCheckoutView = {
  limited: true;
  id: string;
  status: string;
  amount: number | null;
  /** What a payment asked in a currency costs (`value` in cents); null for one asked in sats. */
  price: Price | null;
  expiresAt: string;
  merchant: { displayName: string };
};

/**
 * What `GET /api/pay/[id]` returns with the link's access token, and `POST /api/pay/[id]/read` to the
 * payment's buyer: everything the buyer's checkout shows and verifies,
 * nothing private (no webhook, metadata, idempotency key or artifacts). The buyer's browser trusts
 * none of it for funds: it verifies the contract against the signed actions, its own arbiter pin,
 * its own key and the operator's info.
 */
export type CheckoutView = {
  limited: false;
  /** The token of the payment's link (`paymentAccessToken`), for the page to keep and to print. */
  accessToken: string;
  id: string;
  status: string;
  /** Sats; null on a payment priced in a currency until its buyer registers, like `fee`. */
  amount: number | null;
  fee: number | null;
  /** What a payment asked in a currency costs (`value` in cents); null for one asked in sats. */
  price: Price | null;
  /** The signed quotes that turned `price` into `amount` at registration; null before it, and in sats. */
  rate: Rate | null;
  /** The fee rate frozen at creation, basis points. */
  feeBps: number;
  description: string;
  /** The line items sold (their total is `amount`); empty when the payment has none. */
  items: PaymentItem[];
  reference: string | null;
  /** 32-byte hex, one of the `paymentRef` inputs. */
  nonce: string;
  expiresAt: string;
  successUrl: string | null;
  cancelUrl: string | null;
  network: string;
  merchant: {
    pubkey: string;
    /** The stored column, for display only: the checkout shows the SIGNED name once verified. */
    displayName: string;
    /**
     * The merchant's signed payout settings the contract was built from (frozen at registration;
     * the current ones before it), published only when the signed body is exactly
     * `{ displayName, payoutAddress }` (older bodies also carried the webhook URL) and really signed by
     * this merchant; else null.
     */
    payoutAction: SignedActionRecord | null;
  };
  /**
   * The arbiter's signed fee settings frozen with this payment at creation (rate and fee
   * address); for payments created before that was recorded, the current ones.
   */
  feeAddressAction: SignedActionRecord | null;
  /**
   * The value of the payment's coin as the watcher saw it (null before one): below `amount` it is
   * an underpaid payment, and the checkout must not ask for a second payment.
   */
  paidAmount: number | null;
  /** The payment's coin the watcher follows (`txid:vout`): the receipt releases this one. */
  coinOutpoint: string | null;
  /** True once the buyer stored a signed release (pay page) for the merchant to co-sign. */
  buyerRelease: boolean;
  /**
   * The partial refund the merchant offered and signed (its share of the coin and, as a note,
   * which items it is for), or null. The buyer's receipt rebuilds the transaction from the share
   * and fetches the PSBTs from `GET /api/pay/<id>/refund-offer`; nothing here is trusted for funds.
   */
  refundOffer: RefundOfferSummary | null;
  /**
   * Sats the buyer received when the payment was refunded (partially or not) or resolved by the
   * arbiter's verdict (the buyer's leg); else null.
   */
  refundedAmount: number | null;
  /** Which items the refund gave back (per line, by position in `items`; cents if priced); empty when none. */
  refundedItems: ItemRefund[];
  /**
   * How a dispute ended (`resolved`): `arbitrate`, the arbiter's verdict; `fallback`, no verdict
   * before `arbitrateBy`, so the coin went back to the buyer. Null otherwise.
   */
  verdict: "arbitrate" | "fallback" | null;
  /** True once the buyer's reason for a dispute is stored (the reason itself is never public). */
  disputeOpened: boolean;
  /**
   * The contract version the payment pinned (`contractVersionOf` of its stored artifacts, 64 hex).
   * A label only: the browser finds the artifacts in its own bundled registry (unknown version:
   * blocked) and re-derives the address with them.
   */
  contractVersion: string;
  /** Null until a buyer registered: then the frozen parameters and the address the server derived. */
  contract: {
    params: unknown;
    address: string;
    buyerPubkey: string;
    buyerRefundAddress: string;
    /**
     * The buyer's signed registration, the proof of `buyerRefundAddress` for a device that has only the
     * receipt code (`signedRefundAddress`). Null when it cannot be read.
     */
    registration: SignedActionRecord | null;
    claimAt: string | null;
    arbitrateBy: string | null;
  } | null;
};

/** The limited view, or null for an unknown id. Throws like {@link getCheckoutView}. */
export async function getLimitedCheckoutView(id: string): Promise<LimitedCheckoutView | null> {
  if (!isPaymentId(id)) return null;
  const row = await lenientDb.payment.findUnique({
    where: { id },
    select: {
      ...PAYMENT_TERMS_SELECT,
      status: true,
      expiresAt: true,
      merchant: { select: { displayName: true } },
    },
  });
  if (!row) return null;
  assertPaymentTerms(row);
  const { displayName } = row.merchant;
  return {
    limited: true,
    id: row.id,
    status: row.status,
    amount: row.amount,
    price: storedPrice(row),
    expiresAt: row.expiresAt.toISOString(),
    merchant: { displayName: displayName === UNREADABLE ? "" : displayName },
  };
}

/**
 * The full view of a payment, or null for an unknown id. Throws `PaymentAlteredError` when the row is not
 * the one the merchant created: the buyer must not see another merchant's or another amount's.
 */
export async function getCheckoutView(id: string): Promise<CheckoutView | null> {
  if (!isPaymentId(id)) return null;
  const row = await lenientDb.payment.findUnique({
    where: { id },
    select: {
      ...PAYMENT_TERMS_SELECT,
      status: true,
      artifact: true,
      disputedArtifact: true,
      expiresAt: true,
      buyerPubkey: true,
      buyerRefundAddress: true,
      contractAddress: true,
      contractParams: true,
      claimAt: true,
      arbitrateBy: true,
      paidAmount: true,
      coinOutpoint: true,
      buyerReleasePsbt: true,
      merchantRefundOffer: true,
      refundedAmount: true,
      refundedItems: true,
      verdict: true,
      disputeActionId: true,
      feeAction: { select: SIGNED_ACTION_SELECT },
      payoutAction: { select: SIGNED_ACTION_SELECT },
      buyerAction: { select: SIGNED_ACTION_SELECT },
      merchant: {
        select: {
          pubkey: true,
          displayName: true,
          settingsAction: { select: SIGNED_ACTION_SELECT },
        },
      },
    },
  });
  if (!row) return null;
  assertPaymentTerms(row);

  // Frozen at registration; before it (or for rows from before the column) the current one.
  const payoutAction =
    toSignedActionRecord(row.payoutAction) ?? toSignedActionRecord(row.merchant.settingsAction);
  const feeAddressAction = publicFeeAction(
    toSignedActionRecord(row.feeAction) ?? (await getSettingsRow()).feeAddressAction
  );
  const registered =
    row.contractParams && row.contractAddress && row.buyerPubkey && row.buyerRefundAddress;

  const { displayName } = row.merchant;
  const price = storedPrice(row);
  return {
    limited: false,
    accessToken: paymentAccessToken(row.id),
    id: row.id,
    status: row.status,
    amount: row.amount,
    fee: row.fee,
    price,
    // Only a priced row's seal covers the column.
    rate: price ? storedRate(row.rate) : null,
    feeBps: row.feeBps,
    description: row.description,
    items: parseItems(row.items),
    reference: row.reference,
    nonce: row.nonce,
    expiresAt: row.expiresAt.toISOString(),
    successUrl: row.successUrl,
    cancelUrl: row.cancelUrl,
    network: config.network,
    merchant: {
      pubkey: row.merchant.pubkey,
      displayName: displayName === UNREADABLE ? "" : displayName,
      payoutAction: verifyPayoutAction(payoutAction, row.merchant.pubkey).ok ? payoutAction : null,
    },
    feeAddressAction,
    paidAmount: row.paidAmount === null ? null : Number(row.paidAmount),
    coinOutpoint: row.coinOutpoint,
    buyerRelease: parseBuyerRelease(row.buyerReleasePsbt) !== null,
    refundOffer: offerSummary(row.merchantRefundOffer),
    refundedAmount: row.refundedAmount === null ? null : Number(row.refundedAmount),
    refundedItems: parseItemRefunds(row.refundedItems),
    verdict: row.verdict === "arbitrate" || row.verdict === "fallback" ? row.verdict : null,
    disputeOpened: row.disputeActionId !== null,
    contractVersion: contractVersionOf(row.artifact, row.disputedArtifact),
    contract: registered
      ? {
          params: JSON.parse(row.contractParams!) as unknown,
          address: row.contractAddress!,
          buyerPubkey: row.buyerPubkey!,
          buyerRefundAddress: row.buyerRefundAddress!,
          registration: actionOf(toSignedActionRecord(row.buyerAction), {
            pubkey: row.buyerPubkey!,
            method: "POST",
            path: `/api/pay/${row.id}/contract`,
          }),
          claimAt: row.claimAt?.toISOString() ?? null,
          arbitrateBy: row.arbitrateBy?.toISOString() ?? null,
        }
      : null,
  };
}

/**
 * The merchant's stored partial refund offer (its share and signed PSBTs) while the payment is
 * `paid` or `disputed`, else null. The buyer's browser trusts none of it: it rebuilds the spend.
 */
export async function getPublicRefundOffer(id: string) {
  if (!isPaymentId(id)) return null;
  const row = await db.payment.findUnique({
    where: { id },
    select: { status: true, merchantRefundOffer: true },
  });
  if (!row || (row.status !== "paid" && row.status !== "disputed")) return null;
  return parseRefundOffer(row.merchantRefundOffer);
}
