import "server-only";

import type { Prisma } from "@prisma/client";
import { db, lenientDb } from "@/db";
import type { SignedActionRecord } from "@/lib/auth/verify-signed-action";
import {
  SIGNED_ACTION_SELECT,
  actionOf,
  toSignedActionRecord,
} from "@/lib/backend/signed-action-record";
import { storedPrice, storedRate } from "@/lib/backend/query-payments";
import { contractVersionOf } from "@/lib/contract/versions";
import { parseFlags, type PaymentFlag } from "@/lib/payment-flags";
import type { Price } from "@/lib/rate/money";
import type { Rate } from "@/lib/rate/rate";
import { EVENT_TYPE_FOR } from "@/lib/webhooks/events";

export const ADMIN_DISPUTES_PAGE_SIZE = 20;

export type AdminDisputeRow = {
  id: string;
  merchantName: string;
  /** Sats. A disputed payment has them; null only on a row somebody emptied. */
  amount: number | null;
  fee: number | null;
  /** ponytail: no dedicated column yet; the watcher's last write to the row (the transition). */
  disputedAt: string;
  arbitrateBy: string | null;
  /** Why the payment's funds need a person: put on-chain, or their batch swept. Else null. */
  flag: "unrolled" | "swept" | null;
};

const flagOf = (flags: readonly PaymentFlag[]): AdminDisputeRow["flag"] =>
  flags.includes("unrolled") ? "unrolled" : flags.includes("swept") ? "swept" : null;

export type AdminDisputeFilter = "disputed" | "attention";

// The default view is disputed payments; "attention" is swept or unrolled ones (any status, they need a person).
const WHERE: Record<AdminDisputeFilter, Prisma.PaymentWhereInput> = {
  disputed: { status: "disputed" },
  attention: { OR: [{ flags: { contains: "swept" } }, { flags: { contains: "unrolled" } }] },
};
// What the detail accepts: either view, and a dispute that is over, however it ended (verdict, nobody's
// decision, a refund by the parties): the arbiter may have it open. The `payment.disputed` event says so,
// written with the status by the watcher alone and never pruned. Not the buyer's reason: a payment nobody
// disputed on the network can have one.
const DETAIL_WHERE: Prisma.PaymentWhereInput = {
  OR: [
    WHERE.disputed,
    WHERE.attention,
    { webhookEvents: { some: { type: EVENT_TYPE_FOR.disputed } } },
  ],
};

/** Disputes by arbitration deadline, soonest first (`GET /api/admin/disputes`). */
export async function listAdminDisputes(
  page: number,
  filter: AdminDisputeFilter = "disputed",
  pageSize = ADMIN_DISPUTES_PAGE_SIZE
): Promise<{ data: AdminDisputeRow[]; total: number; pageSize: number }> {
  const [rows, total] = await Promise.all([
    lenientDb.payment.findMany({
      where: WHERE[filter],
      orderBy: [{ arbitrateBy: { sort: "asc", nulls: "last" } }, { id: "asc" }],
      skip: (page - 1) * pageSize,
      take: pageSize,
      include: { merchant: { select: { displayName: true } } },
    }),
    db.payment.count({ where: WHERE[filter] }),
  ]);
  return {
    data: rows.map((p) => ({
      id: p.id,
      merchantName: p.merchant.displayName,
      amount: p.amount,
      fee: p.fee,
      disputedAt: p.updatedAt.toISOString(),
      arbitrateBy: p.arbitrateBy?.toISOString() ?? null,
      flag: flagOf(parseFlags(p.flags)),
    })),
    total,
    pageSize,
  };
}

export type AdminDisputeDetail = AdminDisputeRow & {
  status: string;
  flags: ReturnType<typeof parseFlags>;
  merchantPubkey: string;
  buyerPubkey: string | null;
  description: string;
  contractAddress: string | null;
  /**
   * What the payment was asked in a currency and the quotes that gave its sats; null for a sats one.
   * The gateway's words until the arbiter's browser verifies the rate against the contract.
   */
  price: Price | null;
  rate: Rate | null;
  /** The contract version the payment pinned (`contractVersionOf`, 64 hex): a label for the registry. */
  contractVersion: string;
  contractParams: unknown;
  /** With the id and the merchant key, the inputs of the contract's `paymentRef`. */
  reference: string | null;
  nonce: string;
  /** The payment's coin as the watcher stores it (at the dispute script once disputed). */
  coinOutpoint: string | null;
  coinValue: number | null;
  /** The buyer's reason and its signed action: both null until the Phase 4 buyer flow. */
  disputeReason: string | null;
  disputeAction: SignedActionRecord | null;
  /** The arbiter's signed verdict record (body `{ buyerAmount, txid }`), null until posted. */
  verdictAction: SignedActionRecord | null;
};

/** One payment that is or was disputed, or is swept or unrolled; else null (404). */
export async function getAdminDispute(id: string): Promise<AdminDisputeDetail | null> {
  const p = await lenientDb.payment.findFirst({
    where: { id, ...DETAIL_WHERE },
    include: {
      merchant: { select: { displayName: true } },
      disputeAction: { select: SIGNED_ACTION_SELECT },
      verdictAction: { select: SIGNED_ACTION_SELECT },
    },
  });
  if (!p) return null;
  const flags = parseFlags(p.flags);
  const price = storedPrice(p);
  return {
    id: p.id,
    merchantName: p.merchant.displayName,
    amount: p.amount,
    fee: p.fee,
    disputedAt: p.updatedAt.toISOString(),
    arbitrateBy: p.arbitrateBy?.toISOString() ?? null,
    flag: flagOf(flags),
    status: p.status,
    flags,
    merchantPubkey: p.merchantPubkey,
    buyerPubkey: p.buyerPubkey,
    description: p.description,
    contractAddress: p.contractAddress,
    price,
    rate: price ? storedRate(p.rate) : null,
    contractVersion: contractVersionOf(p.artifact, p.disputedArtifact),
    contractParams: p.contractParams ? (JSON.parse(p.contractParams) as unknown) : null,
    reference: p.reference,
    nonce: p.nonce,
    coinOutpoint: p.coinOutpoint,
    coinValue: p.paidAmount === null ? null : Number(p.paidAmount),
    disputeReason: p.disputeReason,
    disputeAction: actionOf(toSignedActionRecord(p.disputeAction), {
      method: "POST",
      path: `/api/pay/${p.id}/dispute`,
    }),
    verdictAction: actionOf(toSignedActionRecord(p.verdictAction), {
      method: "POST",
      path: `/api/admin/disputes/${p.id}/verdict`,
    }),
  };
}
