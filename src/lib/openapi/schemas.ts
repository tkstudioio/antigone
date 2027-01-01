import { z } from "zod";
import type { SignedActionRecord } from "@/lib/auth/verify-signed-action";
import type { CheckoutView, LimitedCheckoutView } from "@/lib/backend/query-checkout";
import type { PaymentDto } from "@/lib/backend/query-payments";
import type { PaymentParams } from "@/lib/contract/params";
import { PAYMENT_FLAGS } from "@/lib/payment-flags";
import { paymentItemSchema, satsItemRefundSchema, type ItemRefund } from "@/lib/payment-items";
import { PAYMENT_STATUSES } from "@/lib/payment-status";
import { PAYMENT_EVENT_TYPES, type PaymentEvent } from "@/lib/webhooks/sign";

// Response and webhook schemas of the integrator-facing API, for the generated OpenAPI document
// (`pnpm docs:openapi`, src/lib/openapi/document.ts). Request bodies come straight from
// `src/validators`. The routes return TypeScript types, not these schemas, so each schema below is
// pinned to its type by a compile-time equality check (`Same`): changing a DTO without changing its
// schema breaks `tsc`, so the published reference cannot drift from the code.

type Same<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
/** Compiles only when `T` is `true`. */
function assertSame<T extends true>(): T | undefined {
  return undefined;
}

const sats = z.number().int().min(0);
const NEVER_NULL_WITH_AMOUNT = "Never null on a payment created with `amount`.";
/**
 * A field the types have and the API does not publish yet: documented as null. The cast keeps the
 * equality check with the type on the field's name.
 */
const reserved = <T>() =>
  z.null().meta({ description: "Reserved: always null." }) as unknown as z.ZodType<T | null>;
const hex64 = z.string().regex(/^[0-9a-f]{64}$/);
const pubkey = z
  .string()
  .regex(/^0[23][0-9a-f]{64}$/)
  .meta({ description: "33-byte compressed secp256k1 public key, hex." });
const script = z
  .string()
  .regex(/^5120[0-9a-f]{64}$/i)
  .meta({ description: "34-byte Taproot pkScript, hex (`5120…`)." });
const isoDate = z.iso.datetime();

export const paymentStatusSchema = z.enum(PAYMENT_STATUSES).meta({
  id: "PaymentStatus",
  description:
    "Lifecycle status. Terminal: `released`, `refunded`, `resolved`. See the Payment lifecycle guide.",
});

export const paymentFlagSchema = z.enum(PAYMENT_FLAGS).meta({
  id: "PaymentFlag",
  description: "A watcher alert on the payment. Flags are never removed once set.",
});

export const errorSchema = z
  .object({
    error: z.string().meta({ description: "Human-readable reason." }),
    issues: z
      .array(z.object({ path: z.string(), message: z.string() }))
      .optional()
      .meta({ description: "Field errors (422 `Invalid payment request` only)." }),
    minimum: z
      .number()
      .int()
      .optional()
      .meta({ description: "Smallest payable amount in sats (422 amount too small only)." }),
  })
  .meta({ id: "Error" });

export const extraCoinSchema = z
  .object({
    outpoint: z.string().meta({ description: "`txid:vout` of the coin." }),
    value: sats.meta({ description: "Value of the coin, sats." }),
  })
  .meta({ id: "ExtraCoin" });

export const paymentItemOpenApiSchema = paymentItemSchema.meta({
  id: "PaymentItem",
  description:
    "One line of what was sold: `quantity` × `unitPrice` sats of `name`. The lines' total is the payment's `amount`.",
});

// The cents of a priced payment's entry (`value`) are not published yet, like `price`: the cast keeps the
// equality check with the type.
export const itemRefundOpenApiSchema = satsItemRefundSchema.meta({
  id: "ItemRefund",
  description:
    "Sats refunded of one line: `index` is the line's position in the payment's `items` (0-based), `amount` at most that line's total.",
}) as unknown as z.ZodType<ItemRefund>;
// The cast turns the check off there, so what is published is compared with the sats entry of the type here.
assertSame<
  Same<z.infer<typeof satsItemRefundSchema>, Omit<Extract<ItemRefund, { amount: number }>, "value">>
>();

export const paymentSchema = z
  .object({
    id: z.string().meta({ description: "`pay_` + 32 hex characters." }),
    merchantPubkey: pubkey.meta({
      description: "The merchant the payment pays. Compare it with your own public key.",
    }),
    reference: z
      .string()
      .nullable()
      .meta({ description: "Your own reference (e.g. the order id), as sent at creation." }),
    status: paymentStatusSchema,
    checkoutUrl: z.string().meta({
      description:
        "Hosted checkout page to send the buyer to: `${APP_URL}/pay/<id>#c=<pin>.<token>`. Use it exactly as returned: without the part after `#` the page cannot open the order and does not take the payment. Whoever has the whole link can read the order.",
    }),
    amount: sats.nullable().meta({
      description: `Amount the buyer pays, integer sats. ${NEVER_NULL_WITH_AMOUNT}`,
    }),
    fee: sats.nullable().meta({
      description: `Gateway fee, sats, taken out of \`amount\` when the payment settles. ${NEVER_NULL_WITH_AMOUNT}`,
    }),
    price: reserved<NonNullable<PaymentDto["price"]>>(),
    rate: reserved<NonNullable<PaymentDto["rate"]>>(),
    expiresAt: isoDate.meta({
      description:
        "While `created`: the link's deadline (creation + `linkTtlMinutes`, else the merchant's default, else `CHECKOUT_TTL_MINUTES`). Once the buyer clicks Pay (registers): the pay deadline, registration + `PAY_WINDOW_MINUTES`. Not a contract deadline: a late payment still counts.",
    }),
    contractAddress: z.string().nullable().meta({
      description:
        "Arkade address of the payment contract. Null until the buyer opens the checkout.",
    }),
    paidAt: isoDate.nullable().meta({ description: "When the paying coin was created." }),
    paidAmount: sats.nullable().meta({
      description:
        "Value of the payment's coin, sats: above `amount` when overpaid, below it when underpaid (flag `underpaid`).",
    }),
    refundedAmount: sats.nullable().meta({
      description:
        "Sats the buyer got back once the payment is `refunded` (the whole coin for a full refund, the buyer's leg for a partial refund) or `resolved` (the buyer's leg of the verdict). Null otherwise.",
    }),
    items: z.array(paymentItemOpenApiSchema).meta({
      description: "The line items sent at creation; empty for a payment created without items.",
    }),
    refundedItems: z.array(itemRefundOpenApiSchema).meta({
      description:
        "Which items the refund gave back once the payment is `refunded`: every line for a whole refund, the merchant's per-item choice for a partial one. Empty when the payment has no items or the refund was a plain amount.",
    }),
    flags: z.array(paymentFlagSchema),
    extraCoins: z.array(extraCoinSchema).meta({
      description: "Other funded coins at the same address (e.g. the buyer paid twice).",
    }),
    settledAt: isoDate
      .nullable()
      .meta({ description: "When the gateway saw the payment reach a terminal status." }),
    txids: z.array(hex64).meta({
      description: "The funding coin's txid, then each Arkade transaction that spent the coin.",
    }),
  })
  .meta({ id: "Payment" });
assertSame<Same<z.infer<typeof paymentSchema>, PaymentDto>>();

export const paymentParamsSchema = z
  .object({
    amount: sats,
    fee: sats,
    merchantPk: pubkey,
    buyerPk: pubkey,
    arbiterPk: pubkey,
    merchantScript: script,
    buyerRefundScript: script,
    feeScript: script,
    claimAt: z.number().int().meta({ description: "Unix seconds: end of the dispute window (T)." }),
    arbitrateBy: z
      .number()
      .int()
      .meta({ description: "Unix seconds: the arbiter's deadline (T2)." }),
    renewalWindow: z
      .number()
      .int()
      .meta({ description: "Seconds before batch expiry from which `renew` is allowed." }),
    maxRenewFee: sats,
    paymentRef: hex64,
  })
  .meta({
    id: "PaymentParams",
    description: "The 13 constructor parameters of the payment covenant, frozen at registration.",
  });
assertSame<Same<z.infer<typeof paymentParamsSchema>, PaymentParams>>();

export const paymentEventTypeSchema = z.enum(PAYMENT_EVENT_TYPES).meta({ id: "PaymentEventType" });

export const paymentEventSchema = z
  .object({
    id: z.string().meta({
      description: "`evt_` + 32 hex. The same on every retry: deduplicate on it.",
    }),
    type: paymentEventTypeSchema,
    createdAt: isoDate.meta({ description: "When the status changed." }),
    data: z.object({
      paymentId: z.string(),
      sequence: z.number().int().optional().meta({
        description:
          "1, 2, 3, … per payment, in the order the changes happened. Events can arrive out of order: ignore one whose `sequence` is not above the highest you processed for the payment. Absent in events written before it existed.",
      }),
      reference: z.string().nullable(),
      nonce: hex64.meta({ description: "32-byte hex, an input of `paymentRef`." }),
      status: z
        .string()
        .meta({ description: "Status after the change: `type` without `payment.`." }),
      amount: sats.nullable().meta({ description: NEVER_NULL_WITH_AMOUNT }),
      fee: sats.nullable().meta({ description: NEVER_NULL_WITH_AMOUNT }),
      paidAmount: sats.nullable(),
      flags: z.array(z.string()).meta({
        description:
          "The watcher's flags (`PaymentFlag`) as of the change. `late`: paid by a coin created after the pay deadline, so check the price before you ship; it is on `payment.paid` and on every later event of the payment.",
      }),
      contractVersion: hex64,
      contractAddress: z.string().nullable(),
      params: paymentParamsSchema.nullable(),
      txids: z.array(z.string()),
      refundAmount: sats.nullable().optional().meta({
        description:
          "On `payment.refunded`: sats the buyer got back (whole coin, or the buyer's leg of a partial refund). Null or absent on other events.",
      }),
      items: z.array(paymentItemOpenApiSchema).optional().meta({
        description: "The payment's line items; empty when it has none.",
      }),
      refundedItems: z.array(itemRefundOpenApiSchema).optional().meta({
        description: "On `payment.refunded`: which items the refund gave back; empty otherwise.",
      }),
    }),
  })
  .meta({ id: "PaymentEvent" });
// `price` and `rate` are not published yet, and a payment in sats sends neither.
type PublishedEvent = {
  [K in keyof PaymentEvent]: K extends "data"
    ? Omit<PaymentEvent["data"], "price" | "rate">
    : PaymentEvent[K];
};
assertSame<Same<z.infer<typeof paymentEventSchema>, PublishedEvent>>();

export const signedActionSchema = z
  .object({
    id: z.number().int(),
    pubkey,
    audience: z.string().meta({
      description:
        "Origin of the gateway the request was signed for. Part of the signed message: compare it with the origin you trust.",
    }),
    method: z.string(),
    path: z.string(),
    ts: z.number().int(),
    nonce: z.string(),
    bodySha256: hex64,
    body: z.string().nullable(),
    signature: z.string(),
  })
  .meta({
    id: "SignedAction",
    description:
      "A stored signed request: browsers re-verify the Schnorr signature over it instead of trusting the server.",
  });
assertSame<Same<z.infer<typeof signedActionSchema>, SignedActionRecord>>();

export const limitedCheckoutViewSchema = z
  .object({
    limited: z.literal(true),
    id: z.string(),
    status: z.string(),
    amount: sats.nullable().meta({ description: NEVER_NULL_WITH_AMOUNT }),
    price: reserved<NonNullable<LimitedCheckoutView["price"]>>(),
    expiresAt: z.string(),
    merchant: z.object({ displayName: z.string() }),
  })
  .meta({
    id: "LimitedCheckoutView",
    description: "What the payment id alone gives: nothing of the order.",
  });
assertSame<Same<z.infer<typeof limitedCheckoutViewSchema>, LimitedCheckoutView>>();

export const checkoutViewSchema = z
  .object({
    limited: z.literal(false),
    accessToken: z.string().meta({ description: "The token of the payment's link." }),
    id: z.string(),
    status: z.string(),
    amount: sats.nullable().meta({ description: NEVER_NULL_WITH_AMOUNT }),
    fee: sats.nullable().meta({ description: NEVER_NULL_WITH_AMOUNT }),
    price: reserved<NonNullable<CheckoutView["price"]>>(),
    rate: reserved<NonNullable<CheckoutView["rate"]>>(),
    feeBps: z.number().int(),
    description: z.string(),
    items: z.array(paymentItemOpenApiSchema).meta({
      description:
        "The line items sold (their total is `amount`); empty when the payment has none.",
    }),
    reference: z.string().nullable(),
    nonce: hex64,
    expiresAt: z.string(),
    successUrl: z
      .string()
      .nullable()
      .meta({ description: "Null when the payment was created without return URLs (dashboard)." }),
    cancelUrl: z.string().nullable(),
    network: z.string(),
    merchant: z.object({
      pubkey: z.string(),
      displayName: z.string(),
      payoutAction: signedActionSchema.nullable(),
    }),
    feeAddressAction: signedActionSchema.nullable(),
    paidAmount: sats.nullable(),
    coinOutpoint: z.string().nullable(),
    buyerRelease: z.boolean().meta({
      description:
        "Legacy: true once the buyer stored a signed release for the merchant to co-sign. Only payments on a contract version whose `release` needs the merchant (created before it became buyer-only) ever store one.",
    }),
    contractVersion: hex64.meta({
      description:
        "The contract version the payment pinned (sha256 of the artifact hashes). A label: the browser derives with the artifacts of this version from its own bundled registry.",
    }),
    disputeOpened: z.boolean(),
    refundOffer: z
      .object({ merchantShare: sats, items: z.array(itemRefundOpenApiSchema) })
      .nullable()
      .meta({
        description:
          "The partial refund the merchant offered and signed (its share, and as a note which items it is for), waiting for the buyer to co-sign; null when none.",
      }),
    refundedAmount: sats.nullable().meta({
      description:
        "Sats the buyer received when the payment was refunded or resolved by a verdict (the buyer's leg); null otherwise.",
    }),
    refundedItems: z.array(itemRefundOpenApiSchema).meta({
      description: "Which items the refund gave back (sats per line); empty when none.",
    }),
    verdict: z.enum(["arbitrate", "fallback"]).nullable().meta({
      description:
        "How a dispute ended: `arbitrate` (the arbiter's verdict) or `fallback` (no verdict in time: the coin went back to the buyer). Null until `resolved`.",
    }),
    contract: z
      .object({
        params: z.unknown(),
        address: z.string(),
        buyerPubkey: z.string(),
        buyerRefundAddress: z.string(),
        registration: signedActionSchema.nullable().meta({
          description:
            "The buyer's signed registration: proof of the refund address for a device that holds only the receipt code.",
        }),
        claimAt: z.string().nullable(),
        arbitrateBy: z.string().nullable(),
      })
      .nullable(),
  })
  .meta({ id: "CheckoutView" });
assertSame<Same<z.infer<typeof checkoutViewSchema>, CheckoutView>>();

export const syncResultSchema = z
  .object({
    id: z.string(),
    status: paymentStatusSchema,
    read: z.boolean().meta({
      description:
        "Whether the coins were read from the indexer for this answer. False: the status is the stored one.",
    }),
    retryAfterMs: z.number().int().optional().meta({
      description:
        "Only when `read` is false and the payment can still move: ask again after this many milliseconds.",
    }),
  })
  .meta({ id: "SyncResult" });

export const publicConfigSchema = z
  .object({
    arbiterPubkey: pubkey.nullable().meta({
      description: "The arbiter (gateway owner) key every contract carries; pin it once.",
    }),
    feeAddressAction: signedActionSchema.nullable(),
    network: z.string(),
    timing: z.object({
      disputeWindowSec: z.number().int(),
      arbitrationSec: z.number().int(),
      renewalWindowSec: z.number().int(),
      payWindowSec: z.number().int().meta({
        description:
          "Time to pay once the buyer started the payment (registered); the expiry bar total.",
      }),
    }),
  })
  .meta({ id: "PublicConfig" });
