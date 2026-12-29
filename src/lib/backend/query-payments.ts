import "server-only";

import type { Payment, Prisma } from "@prisma/client";
import { db, lenientDb } from "@/db";
import type { SignedActionRecord } from "@/lib/auth/verify-signed-action";
import type { ExtraCoin } from "@/lib/backend/mutations-sync";
import { getSettingsRow, publicFeeAction } from "@/lib/backend/query-settings";
import { SIGNED_ACTION_SELECT, toSignedActionRecord } from "@/lib/backend/signed-action-record";
import { appUrl } from "@/lib/config";
import {
  PAYMENT_TERMS_SELECT,
  assertPaymentTerms,
  hasSealedTerms,
  paymentAccessToken,
  referenceIndexes,
} from "@/lib/crypto/payment-seal";
import { UNREADABLE } from "@/lib/crypto/symmetric";
import { paymentLink } from "@/lib/link-pin";
import { MERCHANT_SETTINGS_PATH } from "@/lib/merchant/settings";
import { parseFlags, type PaymentFlag } from "@/lib/payment-flags";
import { CURRENCIES, type Price } from "@/lib/rate/money";
import { rateSchema, type Rate } from "@/lib/rate/rate";
import {
  parseItemRefunds,
  parseItems,
  type ItemRefund,
  type PaymentItem,
} from "@/lib/payment-items";
import { supportsPartialRefund } from "@/lib/contract/classify";
import { contractVersionOf } from "@/lib/contract/versions";
import type { MerchantPaymentsQuery } from "@/validators/payments";

/** What the public API returns for a payment (`POST` and `GET /api/v1/payments`). */
export type PaymentDto = {
  id: string;
  /** The merchant the payment pays: compare it with your own key. */
  merchantPubkey: string;
  reference: string | null;
  status: Payment["status"];
  checkoutUrl: string;
  /** Sats; null on a payment priced in a currency until its buyer registers, like `fee`. */
  amount: number | null;
  fee: number | null;
  /** What a payment asked in a currency costs (`value` in cents); null for one asked in sats. */
  price: Price | null;
  /** The signed quotes that turned `price` into `amount`; null before that, and for a sats payment. */
  rate: Rate | null;
  expiresAt: string;
  contractAddress: string | null;
  paidAt: string | null;
  /** Sats of the payment's coin: above `amount` when overpaid, below it when underpaid (flag). */
  paidAmount: number | null;
  /** Watcher flags (docs/lifecycle.md), e.g. `underpaid`, `extra_coin`, `swept`. */
  flags: PaymentFlag[];
  /** Other funded coins at the payment's address, which the merchant may refund before T. */
  extraCoins: ExtraCoin[];
  /** Sats the buyer received when the payment became `refunded` (full or partial) or `resolved`; else null. */
  refundedAmount: number | null;
  /** The line items sold (their total is `amount`); empty for a payment created without items. */
  items: PaymentItem[];
  /** Which items the refund gave back (per line, by position in `items`; cents if priced); empty when none. */
  refundedItems: ItemRefund[];
  settledAt: string | null;
  txids: string[];
};

/** The price of a row asked in a currency; null for one asked in sats. */
export function storedPrice({
  currency,
  priceValue,
}: Pick<Payment, "currency" | "priceValue">): Price | null {
  const known = CURRENCIES.find((c) => c === currency);
  return known && priceValue !== null ? { currency: known, value: priceValue } : null;
}

/** The rate registration stored, or null for none and for text that is no rate. */
export function storedRate(text: string | null): Rate | null {
  if (!text) return null;
  try {
    return rateSchema.safeParse(JSON.parse(text)).data ?? null;
  } catch {
    return null;
  }
}

const linkTermsOf = (row: Payment) => ({
  id: row.id,
  merchantPubkey: row.merchantPubkey,
  amount: row.amount,
  price: storedPrice(row),
  description: row.description,
  reference: row.reference,
  successUrl: row.successUrl,
  cancelUrl: row.cancelUrl,
});

/** Null when what is stored cannot be read: an extra coin may be there. */
function parseExtraCoins(text: string | null): ExtraCoin[] | null {
  if (!text) return [];
  try {
    const value: unknown = JSON.parse(text);
    return Array.isArray(value) ? (value as ExtraCoin[]) : null;
  } catch {
    return null;
  }
}

const iso = (date: Date | null) => (date ? date.toISOString() : null);

/** Throws `PaymentAlteredError` for a row that is not the one created: no link is made from it. */
export function toPaymentDto(row: Payment): PaymentDto {
  assertPaymentTerms(row);
  const items = parseItems(row.items);
  const price = storedPrice(row);
  return {
    id: row.id,
    merchantPubkey: row.merchantPubkey,
    reference: row.reference,
    status: row.status,
    checkoutUrl: paymentLink(appUrl(), { ...linkTermsOf(row), items }, paymentAccessToken(row.id)),
    amount: row.amount,
    fee: row.fee,
    price,
    // Only a priced row's seal covers the column.
    rate: price ? storedRate(row.rate) : null,
    expiresAt: row.expiresAt.toISOString(),
    contractAddress: row.contractAddress,
    paidAt: iso(row.paidAt),
    paidAmount: row.paidAmount === null ? null : Number(row.paidAmount),
    flags: parseFlags(row.flags),
    extraCoins: row.extraCoins ? (JSON.parse(row.extraCoins) as ExtraCoin[]) : [],
    refundedAmount: row.refundedAmount === null ? null : Number(row.refundedAmount),
    items,
    refundedItems: parseItemRefunds(row.refundedItems),
    settledAt: iso(row.settledAt),
    txids: row.txids ? (JSON.parse(row.txids) as string[]) : [],
  };
}

/** A payment of this merchant, or null (unknown id and someone else's payment look the same). */
export async function getPaymentForMerchant(
  merchantPubkey: string,
  id: string
): Promise<PaymentDto | null> {
  const row = await lenientDb.payment.findFirst({ where: { id, merchantPubkey } });
  return row ? toPaymentDto(row) : null;
}

// --- Merchant dashboard (session) -------------------------------------------------------------

export const MERCHANT_PAYMENTS_PAGE_SIZE = 20;

/** One row of the dashboard's payments list. */
export type MerchantPaymentRow = Pick<
  PaymentDto,
  | "id"
  | "reference"
  | "status"
  | "amount"
  | "price"
  | "paidAmount"
  | "refundedAmount"
  | "flags"
  | "paidAt"
  | "settledAt"
> & {
  description: string;
  createdAt: string;
  buyerRelease: boolean;
  /** The extra payments still there; null when not known. */
  extraCoins: ExtraCoin[] | null;
  /**
   * The stored payment is not the one created, or cannot be read. Its description is a placeholder and its
   * amount and status are not to be believed.
   */
  altered: boolean;
};

/** What a row of the list needs, the terms to check their seal included: nothing else is decrypted. */
const ROW_SELECT = {
  ...PAYMENT_TERMS_SELECT,
  status: true,
  paidAmount: true,
  refundedAmount: true,
  flags: true,
  extraCoins: true,
  paidAt: true,
  settledAt: true,
  createdAt: true,
  buyerReleasePsbt: true,
} satisfies Prisma.PaymentSelect;

/**
 * The merchant's payments, newest first, paginated, optionally one status and a search
 * (`GET /api/merchant/payments`): any part of the id, or the whole reference, ignoring case. The
 * database holds references and descriptions encrypted, so a part of them cannot be searched.
 */
export async function listMerchantPayments(
  merchantPubkey: string,
  query: MerchantPaymentsQuery,
  pageSize = MERCHANT_PAYMENTS_PAGE_SIZE
): Promise<{ data: MerchantPaymentRow[]; total: number; pageSize: number }> {
  const where: Prisma.PaymentWhereInput = {
    merchantPubkey,
    ...(query.status === "all" ? {} : { status: query.status }),
    ...(query.search
      ? {
          OR: [
            { id: { contains: query.search, mode: "insensitive" } },
            { referenceIndex: { in: referenceIndexes(merchantPubkey, query.search) } },
          ],
        }
      : {}),
  };
  const [rows, total] = await Promise.all([
    lenientDb.payment.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: (query.page - 1) * pageSize,
      take: pageSize,
      select: ROW_SELECT,
    }),
    db.payment.count({ where }),
  ]);
  return {
    data: rows
      .map((row) => ({ row, altered: !hasSealedTerms(row) }))
      .map(({ row, altered }) => ({
        id: row.id,
        altered,
        reference: altered ? null : row.reference,
        status: row.status,
        amount: row.amount,
        price: storedPrice(row),
        paidAmount: row.paidAmount === null ? null : Number(row.paidAmount),
        refundedAmount: row.refundedAmount === null ? null : Number(row.refundedAmount),
        flags: parseFlags(row.flags),
        extraCoins: parseExtraCoins(row.extraCoins),
        paidAt: iso(row.paidAt),
        settledAt: iso(row.settledAt),
        description: altered ? UNREADABLE : row.description,
        createdAt: row.createdAt.toISOString(),
        // Same rule as the detail: a stored release that does not parse is no release.
        buyerRelease: parseBuyerRelease(row.buyerReleasePsbt) !== null,
      })),
    total,
    pageSize,
  };
}

/**
 * The buyer's one-round release (`POST /api/pay/<id>/release`): the Arkade transaction and its
 * checkpoints, each signed by the buyer on input 0, stored as JSON in `buyerReleasePsbt`.
 */
export type StoredBuyerRelease = { psbt: string; checkpoints: string[] };

export function parseBuyerRelease(text: string | null): StoredBuyerRelease | null {
  if (!text) return null;
  try {
    const value = JSON.parse(text) as Partial<StoredBuyerRelease>;
    if (
      typeof value.psbt === "string" &&
      Array.isArray(value.checkpoints) &&
      value.checkpoints.every((cp) => typeof cp === "string")
    ) {
      return { psbt: value.psbt, checkpoints: value.checkpoints };
    }
  } catch {
    // fall through
  }
  return null;
}

/**
 * The merchant's one-round half of a partial refund (`POST /api/merchant/payments/<id>/refund-offer`):
 * its share of the coin, and the Arkade transaction and checkpoints signed by the merchant on input
 * 0, stored as JSON in `merchantRefundOffer` for the buyer's browser to rebuild and co-sign.
 */
export type StoredRefundOffer = {
  merchantShare: number;
  psbt: string;
  checkpoints: string[];
  /** The merchant's per-item breakdown of the refund (a note, never trusted); empty when none. */
  items: ItemRefund[];
};

export function parseRefundOffer(text: string | null): StoredRefundOffer | null {
  if (!text) return null;
  try {
    const value = JSON.parse(text) as Partial<StoredRefundOffer> & { items?: unknown };
    if (
      typeof value.merchantShare === "number" &&
      Number.isSafeInteger(value.merchantShare) &&
      value.merchantShare >= 0 &&
      typeof value.psbt === "string" &&
      Array.isArray(value.checkpoints) &&
      value.checkpoints.every((cp) => typeof cp === "string")
    ) {
      return {
        merchantShare: value.merchantShare,
        psbt: value.psbt,
        checkpoints: value.checkpoints,
        items: parseItemRefunds(value.items),
      };
    }
  } catch {
    // fall through
  }
  return null;
}

/**
 * Everything the merchant's browser needs to verify a payment's contract against its own key and
 * to refund, co-sign a release or renew (`GET /api/merchant/payments/[id]`). The browser trusts
 * none of it for funds: it re-derives the contract, checks the payout against the merchant's own
 * signed settings (`payoutActions`, every signed settings change, newest first) and reads each coin
 * from the Arkade indexer itself before signing anything.
 */
export type MerchantPaymentDetail = PaymentDto & {
  description: string;
  nonce: string;
  feeBps: number;
  createdAt: string;
  buyerPubkey: string | null;
  buyerRefundAddress: string | null;
  /** The frozen constructor parameters (untrusted until verified), or null before registration. */
  contractParams: unknown;
  claimAt: string | null;
  arbitrateBy: string | null;
  /** The payment's coin the watcher follows (`txid:vout`), as last seen. */
  coinOutpoint: string | null;
  vtxoExpiresAt: string | null;
  feeAddressAction: SignedActionRecord | null;
  payoutActions: SignedActionRecord[];
  buyerRelease: StoredBuyerRelease | null;
  /** The partial refund the merchant offered: its share and item breakdown (no PSBTs here). */
  refundOffer: RefundOfferSummary | null;
  /** The contract version the payment pinned (`contractVersionOf`, 64 hex): a label for the browser's registry. */
  contractVersion: string;
  /** False for a payment created before `partialRefund` existed: its stored leaves lack it. */
  partialRefundSupported: boolean;
  /** True once the buyer's dispute reason was recorded (the dispute chat is open). */
  disputeOpened: boolean;
  /**
   * The signed quotes read when a priced payment was found paid late (docs/lifecycle.md#late-payments),
   * for the browser to verify; null otherwise. Not in the public API or webhooks.
   */
  lateRate: Rate | null;
};

const PAYOUT_ACTIONS_LIMIT = 50;

export async function getMerchantPaymentDetail(
  merchantPubkey: string,
  id: string
): Promise<MerchantPaymentDetail | null> {
  const row = await lenientDb.payment.findFirst({
    where: { id, merchantPubkey },
    include: { feeAction: { select: SIGNED_ACTION_SELECT } },
  });
  if (!row) return null;
  const payoutActions = await lenientDb.signedAction.findMany({
    where: { pubkey: merchantPubkey, method: "PUT", path: MERCHANT_SETTINGS_PATH },
    orderBy: { id: "desc" },
    take: PAYOUT_ACTIONS_LIMIT,
    select: SIGNED_ACTION_SELECT,
  });
  const payment = toPaymentDto(row);
  return {
    ...payment,
    lateRate: payment.price ? storedRate(row.lateRate) : null,
    description: row.description,
    nonce: row.nonce,
    feeBps: row.feeBps,
    createdAt: row.createdAt.toISOString(),
    buyerPubkey: row.buyerPubkey,
    buyerRefundAddress: row.buyerRefundAddress,
    contractParams: row.contractParams ? (JSON.parse(row.contractParams) as unknown) : null,
    claimAt: iso(row.claimAt),
    arbitrateBy: iso(row.arbitrateBy),
    coinOutpoint: row.coinOutpoint,
    vtxoExpiresAt: iso(row.vtxoExpiresAt),
    feeAddressAction: publicFeeAction(
      toSignedActionRecord(row.feeAction) ?? (await getSettingsRow()).feeAddressAction
    ),
    // One that does not open proves nothing, and must not hide the others.
    payoutActions: payoutActions
      .map((a) => toSignedActionRecord(a)!)
      .filter((a) => a.body !== null),
    buyerRelease: parseBuyerRelease(row.buyerReleasePsbt),
    refundOffer: offerSummary(row.merchantRefundOffer),
    contractVersion: contractVersionOf(row.artifact, row.disputedArtifact),
    partialRefundSupported: supportsPartialRefund(row.contractLeaves),
    disputeOpened: row.disputeActionId !== null,
  };
}

/** The part of a stored offer that is not a signature: what the status pages show. */
export type RefundOfferSummary = { merchantShare: number; items: ItemRefund[] };

export function offerSummary(text: string | null): RefundOfferSummary | null {
  const offer = parseRefundOffer(text);
  return offer ? { merchantShare: offer.merchantShare, items: offer.items } : null;
}
