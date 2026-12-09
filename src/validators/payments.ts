import { z } from "zod";
import { arkadeAddressSchema, pubkeySchema } from "@/validators";

/** Largest payment: the `amount`/`fee` columns are 32-bit integers (about 20 BTC). */
export const MAX_PAYMENT_AMOUNT = 2_000_000_000;
export const MAX_IDEMPOTENCY_KEY_LENGTH = 255;
export const MAX_METADATA_KEYS = 20;

function isHttpUrl(value: string): boolean {
  try {
    const { protocol } = new URL(value);
    return protocol === "https:" || protocol === "http:";
  } catch {
    return false;
  }
}

const redirectUrlSchema = z.string().max(2048).refine(isHttpUrl, "Must be an absolute http(s) URL");

/** Body of `POST /api/v1/payments`. `amount` is integer satoshi. */
export const createPaymentSchema = z.object({
  amount: z.number().int().positive().max(MAX_PAYMENT_AMOUNT),
  reference: z.string().max(128).optional(),
  description: z.string().min(1).max(500),
  metadata: z
    .record(z.string().max(40), z.string().max(500))
    .refine((m) => Object.keys(m).length <= MAX_METADATA_KEYS, `At most ${MAX_METADATA_KEYS} keys`)
    .optional(),
  successUrl: redirectUrlSchema,
  cancelUrl: redirectUrlSchema,
});

export type CreatePaymentInput = z.infer<typeof createPaymentSchema>;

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
