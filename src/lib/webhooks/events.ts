import "server-only";

import { randomBytes } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { storedPrice, storedRate } from "@/lib/backend/query-payments";
import type { PaymentParams } from "@/lib/contract/params";
import { PAYMENT_TERMS_SELECT, hasSealedTerms } from "@/lib/crypto/payment-seal";
import { AtRestError } from "@/lib/crypto/symmetric";
import { addFlag, parseFlags } from "@/lib/payment-flags";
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

/** A stored JSON column; null when it does not parse, which must not stop the change being recorded. */
function parsed<T>(text: string | null): T | null {
  if (text === null) return null;
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

type EventData = PaymentEvent["data"];

/** What an event says of the order: encrypted and sealed. */
type EventOrder = Pick<EventData, "reference" | "nonce" | "amount" | "fee" | "price" | "rate"> & {
  items: NonNullable<EventData["items"]>;
};

/** What it says of the payment as of the change: none of it encrypted. Kept in `facts` of a held event. */
type EventFacts = Omit<EventData, "paymentId" | "sequence" | keyof EventOrder>;

/** Why an order cannot be put in an event: it does not open here, or it is not the one created. */
export type OrderProblem = "unreadable" | "altered";

/**
 * The payment's order, only if it is the one its creation sealed: somebody who lowers the amount in the
 * database must not get a `payment.paid` that verifies.
 */
async function readOrder(
  client: Prisma.TransactionClient,
  paymentId: string
): Promise<EventOrder | OrderProblem> {
  try {
    const row = await client.payment.findUniqueOrThrow({
      where: { id: paymentId },
      select: PAYMENT_TERMS_SELECT,
    });
    if (!hasSealedTerms(row)) return "altered";
    const { reference, nonce, amount, fee } = row;
    // A payment in sats has neither field. The seal just checked covers both.
    const price = storedPrice(row);
    const priced = price ? { price, rate: storedRate(row.rate) } : {};
    return { reference, nonce, amount, fee, ...priced, items: parseItems(row.items) };
  } catch (error) {
    if (!(error instanceof AtRestError)) throw error;
    return error.missingKey ? "unreadable" : "altered";
  }
}

type EventHead = { id: string; type: string; paymentId: string; sequence: number | null; at: Date };

function payloadOf(head: EventHead, order: EventOrder, facts: EventFacts): string {
  const event: PaymentEvent = {
    id: head.id,
    type: head.type as PaymentEventType,
    createdAt: head.at.toISOString(),
    data: {
      paymentId: head.paymentId,
      ...(head.sequence === null ? {} : { sequence: head.sequence }),
      ...order,
      ...facts,
    },
  };
  return JSON.stringify(event);
}

/**
 * Builds the payload of a held event now that its order opens, and stores it. Returns the problem while it
 * does not.
 */
export async function buildHeldPayload(
  client: Prisma.TransactionClient,
  id: string
): Promise<{ payload: string } | OrderProblem> {
  const event = await client.webhookEvent.findUniqueOrThrow({
    where: { id },
    select: { id: true, type: true, paymentId: true, sequence: true, createdAt: true, facts: true },
  });
  const order = await readOrder(client, event.paymentId);
  if (typeof order === "string") return order;
  const facts = JSON.parse(event.facts ?? "{}") as EventFacts;
  const payload = payloadOf({ ...event, at: event.createdAt }, order, facts);
  await client.webhookEvent.updateMany({
    where: { id, paymentId: event.paymentId },
    data: { payload, facts: null },
  });
  return { payload };
}

/**
 * Writes the event of `type` for the payment as it is now in `tx` (after the transition's write),
 * due at `at`, or `no_endpoint` (never sent) when the merchant has no webhook URL. Returns its id.
 *
 * The status change it comes with is about money, so nothing encrypted may stop it: when the order does not
 * open, or is not the one created (flag `altered`), the event is stored held, without a payload, and the
 * delivery run builds it later ({@link buildHeldPayload}).
 */
export async function createPaymentEvent(
  tx: Prisma.TransactionClient,
  paymentId: string,
  type: PaymentEventType,
  at: Date
): Promise<string> {
  const order = await readOrder(tx, paymentId);
  const row = await tx.payment.findUniqueOrThrow({
    where: { id: paymentId },
    select: {
      merchantPubkey: true,
      status: true,
      paidAmount: true,
      refundedAmount: true,
      refundedItems: true,
      flags: true,
      contractAddress: true,
      contractParams: true,
      txids: true,
      artifact: true,
      disputedArtifact: true,
    },
  });
  if (order === "altered") {
    console.error("[webhooks] event held: the payment was changed after its creation", paymentId);
    const flags = addFlag(row.flags, "altered");
    if (flags !== row.flags) {
      await tx.payment.update({ where: { id: paymentId }, data: { flags } });
    }
  }
  // Whether there is a URL, without reading it.
  const endpoint =
    (await tx.merchant.count({
      where: { pubkey: row.merchantPubkey, webhookUrl: { not: null } },
    })) > 0;
  // The caller's write of the payment row holds its lock, so two events of a payment never read the
  // same maximum.
  const { _max } = await tx.webhookEvent.aggregate({
    where: { paymentId },
    _max: { sequence: true },
  });
  const sequence = (_max.sequence ?? 0) + 1;
  const id = newEventId();
  const facts: EventFacts = {
    status: row.status,
    paidAmount: row.paidAmount === null ? null : Number(row.paidAmount),
    refundAmount: row.refundedAmount === null ? null : Number(row.refundedAmount),
    refundedItems: parseItemRefunds(row.refundedItems),
    flags: parseFlags(row.flags),
    contractVersion: contractVersionOf(row.artifact, row.disputedArtifact),
    contractAddress: row.contractAddress,
    params: parsed<PaymentParams>(row.contractParams),
    txids: parsed<string[]>(row.txids) ?? [],
  };
  const held = typeof order === "string";
  await tx.webhookEvent.create({
    data: {
      id,
      paymentId,
      type,
      sequence,
      payload: held ? null : payloadOf({ id, type, paymentId, sequence, at }, order, facts),
      facts: held ? JSON.stringify(facts) : null,
      status: endpoint ? "pending" : "no_endpoint",
      nextAttemptAt: endpoint ? at : null,
      createdAt: at,
    },
  });
  return id;
}
