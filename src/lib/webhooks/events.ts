import "server-only";

import { randomBytes } from "node:crypto";
import type { Prisma } from "@prisma/client";
import type { PaymentParams } from "@/lib/contract/params";
import { parseFlags } from "@/lib/payment-flags";
import { parseItemRefunds, parseItems } from "@/lib/payment-items";
import type { PaymentStatus } from "@/lib/payment-status";
import { contractVersionOf, type PaymentEvent, type PaymentEventType } from "./sign";

// The webhook outbox (docs/merchant/webhooks.md): `transition()` calls `createPaymentEvent` inside
// the database transaction of its winning compare-and-set, so the event exists if and only if the
// status change does.

/** The event a status change emits; statuses not listed emit none. */
export const EVENT_TYPE_FOR: Partial<Record<PaymentStatus, PaymentEventType>> = {
  paid: "payment.paid",
  disputed: "payment.disputed",
  released: "payment.released",
  refunded: "payment.refunded",
  resolved: "payment.resolved",
  expired: "payment.expired",
};

/** `"evt_" + 32 hex chars`. */
export function newEventId(): string {
  return `evt_${randomBytes(16).toString("hex")}`;
}

/**
 * Writes the event of `type` for the payment as it is now in `tx` (after the transition's write),
 * due at `at`, or `no_endpoint` (never sent) when the merchant has no webhook URL. Returns its id.
 */
export async function createPaymentEvent(
  tx: Prisma.TransactionClient,
  paymentId: string,
  type: PaymentEventType,
  at: Date
): Promise<string> {
  const row = await tx.payment.findUniqueOrThrow({
    where: { id: paymentId },
    select: {
      reference: true,
      nonce: true,
      status: true,
      amount: true,
      fee: true,
      paidAmount: true,
      refundedAmount: true,
      items: true,
      refundedItems: true,
      flags: true,
      contractAddress: true,
      contractParams: true,
      txids: true,
      artifact: true,
      disputedArtifact: true,
      merchant: { select: { webhookUrl: true } },
    },
  });
  // The caller's write of the payment row holds its lock, so two events of a payment never read the
  // same maximum.
  const { _max } = await tx.webhookEvent.aggregate({
    where: { paymentId },
    _max: { sequence: true },
  });
  const sequence = (_max.sequence ?? 0) + 1;
  const id = newEventId();
  const event: PaymentEvent = {
    id,
    type,
    createdAt: at.toISOString(),
    data: {
      paymentId,
      sequence,
      reference: row.reference,
      nonce: row.nonce,
      status: row.status,
      amount: row.amount,
      fee: row.fee,
      paidAmount: row.paidAmount === null ? null : Number(row.paidAmount),
      refundAmount: row.refundedAmount === null ? null : Number(row.refundedAmount),
      items: parseItems(row.items),
      refundedItems: parseItemRefunds(row.refundedItems),
      flags: parseFlags(row.flags),
      contractVersion: contractVersionOf(row.artifact, row.disputedArtifact),
      contractAddress: row.contractAddress,
      params: row.contractParams ? (JSON.parse(row.contractParams) as PaymentParams) : null,
      txids: row.txids ? (JSON.parse(row.txids) as string[]) : [],
    },
  };
  const endpoint = Boolean(row.merchant.webhookUrl);
  await tx.webhookEvent.create({
    data: {
      id,
      paymentId,
      type,
      sequence,
      payload: JSON.stringify(event),
      status: endpoint ? "pending" : "no_endpoint",
      nextAttemptAt: endpoint ? at : null,
      createdAt: at,
    },
  });
  return id;
}
