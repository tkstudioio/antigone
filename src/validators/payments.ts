import { z } from "zod";
import { PAYMENT_STATUSES } from "@/lib/payment-status";
import { linkTtlMinutesSchema, returnUrlSchema } from "@/lib/payment-link";
import {
  NOT_WELL_FORMED,
  isWellFormed,
  itemRefundsSchema,
  itemsTotal,
  paymentItemsSchema,
  type PaymentItem,
} from "@/lib/payment-items";
import { arkadeAddressSchema, pubkeySchema } from "@/validators";

/** Largest payment: the `amount`/`fee` columns are 32-bit integers (about 20 BTC). */
export const MAX_PAYMENT_AMOUNT = 2_000_000_000;
export const MAX_IDEMPOTENCY_KEY_LENGTH = 255;
export const MAX_METADATA_KEYS = 20;

const text = (schema: z.ZodString) => schema.refine(isWellFormed, NOT_WELL_FORMED);

const createPaymentFields = {
  amount: z.number().int().positive().max(MAX_PAYMENT_AMOUNT),
  reference: text(z.string().max(128)).optional(),
  /** Required unless `items` are given (then it defaults to their summary). */
  description: text(z.string().min(1).max(500)).optional(),
  /** What is sold, line by line; their total must equal `amount`. */
  items: paymentItemsSchema.optional(),
  metadata: z
    .record(text(z.string().max(40)), text(z.string().max(500)))
    .refine((m) => Object.keys(m).length <= MAX_METADATA_KEYS, `At most ${MAX_METADATA_KEYS} keys`)
    .optional(),
  successUrl: returnUrlSchema,
  cancelUrl: returnUrlSchema,
  /** Minutes the payment link can be opened; default: the merchant's, else the gateway's. */
  linkTtlMinutes: linkTtlMinutesSchema.optional(),
};

/** The rules that tie `items` to the rest of the body (shared by the API and the dashboard). */
function checkItems(
  body: { amount: number; description?: string; items?: PaymentItem[] },
  ctx: z.RefinementCtx
) {
  if (!body.items) {
    if (!body.description) {
      ctx.addIssue({ code: "custom", path: ["description"], message: "Required without items" });
    }
    return;
  }
  if (itemsTotal(body.items) !== body.amount) {
    ctx.addIssue({
      code: "custom",
      path: ["amount"],
      message: "Must equal the total of the items",
    });
  }
}

/** Body of `POST /api/v1/payments`. `amount` is integer satoshi. */
export const createPaymentSchema = z.object(createPaymentFields).superRefine(checkItems);

export type CreatePaymentInput = z.infer<typeof createPaymentSchema>;

/**
 * Body of the dashboard's signed `POST /api/merchant/payments`: the API's fields without metadata,
 * the return URLs optional: left out is the merchant's default, null is none.
 */
export const merchantCreatePaymentSchema = z
  .object(createPaymentFields)
  .omit({ metadata: true })
  .extend({
    successUrl: returnUrlSchema.nullable().optional(),
    cancelUrl: returnUrlSchema.nullable().optional(),
  })
  .superRefine(checkItems);

export type MerchantCreatePaymentInput = z.infer<typeof merchantCreatePaymentSchema>;

export const idempotencyKeySchema = z.string().min(1).max(MAX_IDEMPOTENCY_KEY_LENGTH);

/**
 * Body of the buyer's signed `POST /api/pay/[id]/contract` (signer `body-pubkey`): the key the
 * buyer's browser generated and the refund address the buyer entered.
 */
export const registerBuyerSchema = z.object({
  pubkey: pubkeySchema,
  buyerRefundAddress: arkadeAddressSchema,
});

export type RegisterBuyerInput = z.infer<typeof registerBuyerSchema>;

/** A base64 PSBT of a release: about 1,500 characters measured, capped with a 5x margin. */
const psbtSchema = z
  .string()
  .min(1)
  .max(8_000)
  .regex(/^[A-Za-z0-9+/]+={0,2}$/, "Must be a base64 PSBT");

/**
 * Body of the buyer's signed `POST /api/pay/[id]/release` (signer `payment-buyer`): the release's
 * Arkade transaction and its checkpoints, each signed by the buyer on input 0 (base64 PSBTs).
 */
export const buyerReleaseSchema = z.object({
  psbt: psbtSchema,
  checkpoints: z.array(psbtSchema).min(1).max(4),
});

export type BuyerReleaseInput = z.infer<typeof buyerReleaseSchema>;

/**
 * Body of the merchant's signed `POST /api/merchant/payments/[id]/refund-offer` (signer
 * `session`): the merchant's share of the coin, and the partial refund's Arkade transaction and
 * checkpoints signed by the merchant on input 0 (base64 PSBTs). The buyer's browser rebuilds the
 * transaction from `merchantShare` and refuses PSBTs that are not exactly that build. `items` is
 * the optional per-item breakdown of the refund.
 */
export const refundOfferSchema = z.object({
  merchantShare: z.number().int().min(0).max(2_000_000_000),
  psbt: psbtSchema,
  checkpoints: z.array(psbtSchema).min(1).max(4),
  /**
   * Which items the refund is for (sats per line): a note for the buyer and the records, never
   * trusted for funds. Shown only when it adds up to the buyer's leg of the transaction.
   */
  items: itemRefundsSchema.optional(),
});

export type RefundOfferInput = z.infer<typeof refundOfferSchema>;

/**
 * Body of the buyer's signed `POST /api/pay/[id]/dispute` (signer `payment-buyer`): why the buyer
 * disputes, and the txid of the `dispute` Arkade transaction the buyer's browser already submitted.
 */
export const disputeSchema = z.object({
  reason: text(z.string().trim().min(1, "Describe the problem").max(2000)),
  txid: z.string().regex(/^[0-9a-f]{64}$/, "Must be a transaction id"),
});

export type DisputeInput = z.infer<typeof disputeSchema>;

/** Query of `GET /api/merchant/payments`: page, a status (or all) and a free-text search. */
export const merchantPaymentsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  status: z.enum(["all", ...PAYMENT_STATUSES]).default("all"),
  search: z.string().trim().max(128).default(""),
});

/** Body of the buyer's signed reads (`POST /api/pay/[id]/read`): nothing, the id is in the path. */
export const buyerReadSchema = z.object({}).strict();

/** Body of the signed `POST /api/merchant/payments/[id]/read`: nothing, the id is in the path. */
export const merchantPaymentReadSchema = z.object({}).strict();

export type MerchantPaymentsQuery = z.infer<typeof merchantPaymentsQuerySchema>;

/**
 * Body of the arbiter's signed `POST /api/admin/disputes/[id]/verdict` (signer `admin`): what the
 * buyer gets, and the txid of the `arbitrate` Arkade transaction the arbiter's browser submitted.
 */
export const verdictSchema = z.object({
  buyerAmount: z.number().int().min(0).max(2_000_000_000),
  txid: z.string().regex(/^[0-9a-f]{64}$/, "Must be a transaction id"),
});

export type VerdictInput = z.infer<typeof verdictSchema>;
