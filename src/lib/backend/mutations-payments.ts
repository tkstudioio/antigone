import "server-only";

import { createHash, randomBytes } from "node:crypto";
import { Prisma } from "@prisma/client";
import { db, lenientDb } from "@/db";
import { getOperatorInfo } from "@/lib/ark/operator";
import { appUrl, config } from "@/lib/config";
import { readContractArtifacts } from "@/lib/contract/artifacts";
import { computeFee, isPayableAmount, minimumPayableAmount } from "@/lib/contract/fee";
import { newPaymentId } from "@/lib/contract/payment-ref";
import { transition } from "@/lib/backend/mutations-sync";
import { getFeeConfig } from "@/lib/backend/query-settings";
import { toPaymentDto, type PaymentDto } from "@/lib/backend/query-payments";
import { resolveLinkTtlMinutes } from "@/lib/payment-link";
import { summarizeItems } from "@/lib/payment-items";
import type { CreatePaymentInput, MerchantCreatePaymentInput } from "@/validators/payments";

/** The merchant has not saved settings (no payout address): it cannot take payments yet. */
export class MerchantNotReadyError extends Error {
  constructor() {
    super("Set a payout address in the merchant settings before creating payments");
    this.name = "MerchantNotReadyError";
  }
}

/** The amount cannot pay the fee and still leave the merchant a viable output. */
export class PaymentAmountTooSmallError extends Error {
  constructor(
    readonly amount: number,
    readonly minimum: number
  ) {
    super(`Amount ${amount} sats is too small: the smallest payable amount is ${minimum} sats`);
    this.name = "PaymentAmountTooSmallError";
  }
}

/** The Idempotency-Key was already used with a different request body. */
export class IdempotencyConflictError extends Error {
  constructor() {
    super("This Idempotency-Key was already used with a different request body");
    this.name = "IdempotencyConflictError";
  }
}

/** The merchant already has as many open (`created`) payment links as it may have. */
export class TooManyOpenPaymentsError extends Error {
  constructor(readonly limit: number) {
    super(
      `You already have ${limit} open payment link${limit === 1 ? "" : "s"}, the most allowed: cancel some or wait for them to expire`
    );
    this.name = "TooManyOpenPaymentsError";
  }
}

/**
 * Bounds the unopened links of one merchant, hence what it can add to the tick's expiry pass. A
 * plain count: concurrent creations may overshoot it by a few, which the rate limits bound.
 */
async function assertOpenPaymentsBelowCap(merchantPubkey: string) {
  const limit = config.maxOpenPayments;
  const open = await db.payment.count({
    where: { merchantPubkey, status: "created" },
    take: limit,
  });
  if (open >= limit) throw new TooManyOpenPaymentsError(limit);
}

/** JSON with object keys sorted at every level: equal requests hash equal in any key order. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export const requestHash = (input: CreatePaymentInput | MerchantCreatePaymentInput) =>
  createHash("sha256").update(canonicalJson(input)).digest("hex");

async function findByKey(merchantPubkey: string, idempotencyKey: string) {
  // Checked by toPaymentDto: a value that does not open does not match the seal.
  return lenientDb.payment.findUnique({
    where: { merchantPubkey_idempotencyKey: { merchantPubkey, idempotencyKey } },
  });
}

function replay(row: NonNullable<Awaited<ReturnType<typeof findByKey>>>, hash: string) {
  const payment = toPaymentDto(row);
  if (row.requestHash !== hash) throw new IdempotencyConflictError();
  return { payment, created: false };
}

/**
 * The fee of a payment asked in sats, at the operator's dust. Throws {@link PaymentAmountTooSmallError}
 * for an amount the contract could not be built for: its own rule (net of the fee and four renewal
 * budgets >= dust), enforced up front so the buyer is never handed a payment that cannot be registered.
 */
async function satsFee(amount: number, feeBps: number): Promise<number> {
  const { dust } = await getOperatorInfo();
  if (!isPayableAmount(amount, feeBps, dust)) {
    throw new PaymentAmountTooSmallError(amount, minimumPayableAmount(feeBps, dust));
  }
  return computeFee(amount, feeBps, dust);
}

/**
 * Create a `created` payment: freeze the fee rate, compute the fee with the operator's dust and
 * set the link's deadline. The contract is derived later, when the buyer opens the checkout.
 *
 * A payment with a `price` has no sats yet, so neither the fee nor the minimum is computed here, and
 * nothing outside the database is asked: the buyer's registration does both.
 *
 * With an `idempotencyKey` the same key and body return the existing payment (`created: false`);
 * the same key with another body throws {@link IdempotencyConflictError}. The unique constraint
 * `(merchantPubkey, idempotencyKey)` decides a race: the loser re-reads the winner's row.
 *
 * Throws {@link TooManyOpenPaymentsError} at the cap of open links (never for a replay).
 */
export async function createPayment(
  merchantPubkey: string,
  input: CreatePaymentInput | MerchantCreatePaymentInput,
  idempotencyKey?: string
): Promise<{ payment: PaymentDto; created: boolean }> {
  const hash = requestHash(input);
  appUrl(); // fail fast (503) before storing a payment whose checkout link cannot be built

  if (idempotencyKey) {
    const existing = await findByKey(merchantPubkey, idempotencyKey);
    if (existing) return replay(existing, hash);
  }

  const merchant = await db.merchant.findUnique({
    where: { pubkey: merchantPubkey },
    select: {
      pubkey: true,
      defaultLinkTtlMinutes: true,
      defaultSuccessUrl: true,
      defaultCancelUrl: true,
    },
  });
  if (!merchant) throw new MerchantNotReadyError();
  await assertOpenPaymentsBelowCap(merchantPubkey);

  // The signed fee settings in force are frozen with the payment: rate and fee address.
  const { feeBps, feeAddressActionId } = await getFeeConfig();
  const price = input.price ?? null;
  // The schema asks for one of the two, and so does the database (payment_price_shape).
  const amount = price ? null : (input.amount ?? null);
  const fee = amount === null ? null : await satsFee(amount, feeBps);
  const linkTtlMinutes = resolveLinkTtlMinutes(
    input.linkTtlMinutes,
    merchant.defaultLinkTtlMinutes,
    config.defaultLinkTtlMs / 60_000
  );
  const artifacts = readContractArtifacts();

  try {
    const row = await db.payment.create({
      data: {
        id: newPaymentId(),
        merchantPubkey,
        reference: input.reference ?? null,
        nonce: randomBytes(32).toString("hex"),
        amount,
        fee,
        currency: price?.currency ?? null,
        priceValue: price?.value ?? null,
        feeBps,
        feeActionId: feeAddressActionId,
        // The schema requires a description unless items are given.
        description: input.description ?? summarizeItems(input.items ?? []),
        items: input.items ? JSON.stringify(input.items) : null,
        metadata: "metadata" in input && input.metadata ? JSON.stringify(input.metadata) : null,
        // Left out: the merchant's default. Null: none, even with a default.
        successUrl: input.successUrl === undefined ? merchant.defaultSuccessUrl : input.successUrl,
        cancelUrl: input.cancelUrl === undefined ? merchant.defaultCancelUrl : input.cancelUrl,
        artifact: artifacts.artifact,
        disputedArtifact: artifacts.disputedArtifact,
        // The link's deadline; registering moves it to the pay window (registerBuyer).
        expiresAt: new Date(Date.now() + linkTtlMinutes * 60_000),
        idempotencyKey: idempotencyKey ?? null,
        requestHash: idempotencyKey ? hash : null,
      },
    });
    return { payment: toPaymentDto(row), created: true };
  } catch (error) {
    if (
      idempotencyKey &&
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    ) {
      const winner = await findByKey(merchantPubkey, idempotencyKey);
      if (winner) return replay(winner, hash);
    }
    throw error;
  }
}

/** The merchant is suspended by the admin: it cannot create payments. */
export class MerchantSuspendedError extends Error {
  constructor() {
    super("Your account is suspended");
    this.name = "MerchantSuspendedError";
  }
}

/**
 * Create a payment from the dashboard (`POST /api/merchant/payments`, a session): the API key
 * check that refuses a suspended merchant does not run there, so it runs here.
 */
export async function createMerchantPayment(
  merchantPubkey: string,
  input: MerchantCreatePaymentInput
): Promise<{ payment: PaymentDto; created: boolean }> {
  const merchant = await db.merchant.findUnique({
    where: { pubkey: merchantPubkey },
    select: { suspendedAt: true },
  });
  if (merchant?.suspendedAt) throw new MerchantSuspendedError();
  return createPayment(merchantPubkey, input);
}

/**
 * Cancel a payment link nobody opened: `created → expired` by compare-and-set, with its
 * `payment.expired` event. Once the buyer registered a coin may already be on its way, so the
 * payment is left to expire by itself ("not-cancellable").
 */
export async function cancelPayment(
  merchantPubkey: string,
  id: string
): Promise<"cancelled" | "not-found" | "not-cancellable"> {
  const row = await db.payment.findFirst({ where: { id, merchantPubkey }, select: { id: true } });
  if (!row) return "not-found";
  return (await transition(id, "created", "expired", {}, {}, { at: new Date() }))
    ? "cancelled"
    : "not-cancellable";
}
