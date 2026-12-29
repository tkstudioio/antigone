import { z } from "zod";
import { PAYMENT_EVENT_TYPES } from "@/lib/webhooks/sign";
import {
  createPaymentSchema,
  MAX_IDEMPOTENCY_KEY_LENGTH,
  MAX_METADATA_KEYS,
} from "@/validators/payments";
import {
  checkoutViewSchema,
  limitedCheckoutViewSchema,
  errorSchema,
  extraCoinSchema,
  itemRefundOpenApiSchema,
  paymentEventSchema,
  paymentEventTypeSchema,
  paymentFlagSchema,
  paymentItemOpenApiSchema,
  paymentParamsSchema,
  paymentSchema,
  paymentStatusSchema,
  publicConfigSchema,
  signedActionSchema,
  syncResultSchema,
} from "./schemas";

// Builds the OpenAPI 3.1 document of the integrator-facing API from the Zod schemas the routes
// validate with (requests, `src/validators`) and the DTO-pinned schemas (responses, `./schemas`).
// Zod 4 emits JSON Schema 2020-12, which is OpenAPI 3.1's schema dialect, so no converter library
// is needed. Written to `public/openapi.json` by `pnpm docs:openapi`; the docs render it.

type Json = Record<string, unknown>;

const COMPONENTS = [
  paymentSchema,
  paymentStatusSchema,
  paymentFlagSchema,
  extraCoinSchema,
  paymentItemOpenApiSchema,
  itemRefundOpenApiSchema,
  errorSchema,
  paymentEventSchema,
  paymentEventTypeSchema,
  paymentParamsSchema,
  signedActionSchema,
  checkoutViewSchema,
  limitedCheckoutViewSchema,
  syncResultSchema,
  publicConfigSchema,
];

/**
 * Drops what Zod emits but a reader does not need: `$schema` and `$id` (each schema is embedded
 * in the document), the safe-integer bounds of every `.int()`, and the long
 * regex Zod adds next to `format: date-time`.
 */
function tidy(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(tidy);
  if (typeof value !== "object" || value === null) return value;
  const out: Json = {};
  for (const [key, child] of Object.entries(value)) {
    if (key === "$id" || key === "$schema") continue;
    if (key === "maximum" && child === Number.MAX_SAFE_INTEGER) continue;
    if (key === "minimum" && child === Number.MIN_SAFE_INTEGER) continue;
    if (key === "pattern" && (value as Json).format === "date-time") continue;
    out[key] = tidy(child);
  }
  return out;
}

const ref = (id: string) => ({ $ref: `#/components/schemas/${id}` });

/** Every schema with a `meta({ id })` of `./schemas`, as `components.schemas`. */
function componentSchemas(): Record<string, Json> {
  const registry = z.registry<{ id: string }>();
  for (const schema of COMPONENTS) {
    const id = (schema.meta() as { id?: string } | undefined)?.id;
    if (!id) throw new Error("component schema without an id");
    registry.add(schema, { id });
  }
  const { schemas } = z.toJSONSchema(registry, {
    target: "draft-2020-12",
    uri: (id) => `#/components/schemas/${id}`,
    unrepresentable: "any",
  });
  return Object.fromEntries(
    Object.entries(schemas).map(([id, schema]) => [id, tidy(schema) as Json])
  );
}

/** The request body of `POST /api/v1/payments`, with field descriptions. */
function createPaymentBody(): Json {
  const schema = z.toJSONSchema(createPaymentSchema, {
    target: "draft-2020-12",
    io: "input",
    unrepresentable: "any",
  }) as Json;
  const descriptions: Record<string, string> = {
    amount: "Amount the buyer pays, integer satoshi (1..2,000,000,000).",
    reference: "Your own reference, e.g. the order id (max 128). Returned in the API and webhooks.",
    description:
      "Shown to the buyer on the checkout (1..500 characters). Required unless `items` are sent: then it defaults to their summary.",
    items:
      "What is sold, line by line (1..50 lines of `{ name, unitPrice, quantity }`, `quantity` defaults to 1). Their total must equal `amount`. Shown to the buyer, returned by the API and webhooks, and what the dashboard refunds item by item.",
    metadata:
      "Up to 20 string pairs (key ≤ 40, value ≤ 500). Stored, never returned by the API or webhooks.",
    successUrl:
      'Absolute http(s) URL. The checkout shows a "Return to the merchant" link to it, with `payment_id` appended, once the payment is received.',
    cancelUrl:
      'Absolute http(s) URL. The checkout shows a "Cancel and return to the merchant" link to it while unpaid.',
  };
  const properties = schema.properties as Record<string, Json>;
  // `price` is not published yet: the documented body is the sats one, which requires `amount`.
  delete properties.price;
  schema.required = ["amount", ...(schema.required as string[])];
  for (const [field, description] of Object.entries(descriptions)) {
    properties[field] = { ...properties[field], description };
  }
  // The key count is a refinement, which the JSON Schema output drops.
  properties.metadata = { ...properties.metadata, maxProperties: MAX_METADATA_KEYS };
  return {
    ...(tidy(schema) as Json),
    examples: [
      {
        amount: 25000,
        reference: "order-1042",
        description: "2 x Espresso beans 250 g",
        metadata: { customerId: "c_381" },
        successUrl: "https://shop.example/orders/1042/thanks",
        cancelUrl: "https://shop.example/cart",
      },
    ],
  };
}

const json = (schema: Json, description: string) => ({
  description,
  content: { "application/json": { schema } },
});
const error = (description: string) => json(ref("Error"), description);

const paymentIdParam = {
  name: "id",
  in: "path",
  required: true,
  description: "Payment id, `pay_` + 32 hex characters.",
  schema: { type: "string", pattern: "^pay_[0-9a-f]{32}$" },
};

const WEBHOOK_WHEN: Record<(typeof PAYMENT_EVENT_TYPES)[number], string> = {
  "payment.paid":
    "The first funded coin at the contract address carries the whole amount (`awaiting_payment` or `expired` → `paid`). Ship only after verifying the event.",
  "payment.disputed":
    "The buyer moved the coin into the dispute contract before `claimAt` (`paid` → `disputed`). Hold shipping, answer in the dispute chat.",
  "payment.released":
    "The coin was spent by `release` (the buyer; payments on the first contract version: buyer + merchant) or `claim` (keyless, after `claimAt`): amount − fee is at your payout address.",
  "payment.refunded":
    "The coin went back to the buyer: your `refund`, a `bounce`, or a refund of the disputed coin.",
  "payment.resolved":
    "A dispute ended: the arbiter's `arbitrate` split, or the keyless `fallback` after `arbitrateBy`.",
  "payment.expired":
    "The checkout expired unpaid (`created`/`awaiting_payment` past `expiresAt`). A late payment can still move it to `paid`.",
  "payment.release_signed":
    "Legacy, only for payments created before `release` became buyer-only (never sent for a current payment, whose release pays you with no action). Not a status change (`data.status` stays `paid`): the buyer signed a release (the payment page no longer offers it). Open the payment in the dashboard and click **Get paid now** to collect now; otherwise the coin is claimed for you after `claimAt`.",
};

function webhooks(): Json {
  return Object.fromEntries(
    PAYMENT_EVENT_TYPES.map((type) => [
      type,
      {
        post: {
          summary: type,
          description: `${WEBHOOK_WHEN[type]}\n\nSent by the tick (every 15 minutes) to your webhook URL; retried after 1 m, 5 m, 30 m, 2 h and 12 h (6 attempts, at the first tick after each wait) until a 2xx. Redirects are not followed; the timeout is 10 s. Verify \`x-gateway-signature\` on the raw body, then deduplicate on \`id\`.`,
          operationId: `webhook-${type.replace(".", "-")}`,
          tags: ["Webhooks"],
          parameters: [
            {
              name: "x-gateway-signature",
              in: "header",
              required: true,
              description:
                "`t=<unix seconds>,v1=<hex HMAC-SHA256(secret, `${t}.${rawBody}`)>`. The secret (`whsec_…`) is used as a UTF-8 string, prefix included.",
              schema: { type: "string" },
            },
            {
              name: "user-agent",
              in: "header",
              required: false,
              schema: { type: "string", const: "AntigonePay-Webhooks/1" },
            },
          ],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  allOf: [
                    ref("PaymentEvent"),
                    { type: "object", properties: { type: { const: type } } },
                  ],
                },
              },
            },
          },
          responses: {
            "2XX": {
              description: "Delivered. Any other answer (3xx included) is a failed attempt.",
            },
          },
        },
      },
    ])
  );
}

export function buildOpenApiDocument(): Json {
  return {
    openapi: "3.1.0",
    info: {
      title: "Antigone Pay API",
      version: "1.0.0",
      description:
        "Self-custodial Bitcoin payments on Arkade. Create a payment from your server, send the buyer to the hosted checkout, and follow the payment with webhooks. Amounts are integer satoshi. Generated from the code by `pnpm docs:openapi`.",
    },
    servers: [
      {
        url: "{gateway}",
        description: "Your Antigone Pay instance",
        variables: { gateway: { default: "http://localhost:3000" } },
      },
    ],
    tags: [
      { name: "Payments", description: "Server-to-server, authenticated with an API key." },
      { name: "Public", description: "Public reads, no authentication." },
      { name: "Webhooks", description: "Events the gateway POSTs to your webhook URL." },
    ],
    paths: {
      "/api/v1/payments": {
        post: {
          operationId: "createPayment",
          summary: "Create a payment",
          description:
            "Creates a payment in status `created` and returns its `checkoutUrl`. No contract exists yet: the buyer's browser registers its key on the checkout, then the contract address appears. Freezes the fee rate and the arbiter-signed fee settings. Send an `Idempotency-Key` (your order id) so a retried request never creates a second payment.",
          tags: ["Payments"],
          security: [{ apiKey: [] }],
          parameters: [
            {
              name: "Idempotency-Key",
              in: "header",
              required: false,
              description: `1..${MAX_IDEMPOTENCY_KEY_LENGTH} characters, scoped to your merchant account. The same key with the same body returns the existing payment (200, current state); with another body, 422.`,
              schema: { type: "string", minLength: 1, maxLength: MAX_IDEMPOTENCY_KEY_LENGTH },
            },
          ],
          requestBody: {
            required: true,
            content: { "application/json": { schema: createPaymentBody() } },
          },
          responses: {
            "201": json(ref("Payment"), "Payment created."),
            "200": json(ref("Payment"), "Idempotent replay: the existing payment, as it is now."),
            "409": error(
              "Idempotent replay of a payment that is no longer the one you created (its merchant, amount or order was changed): do not use it."
            ),
            "400": error("The body is not valid JSON."),
            "401": error("Missing, malformed, unknown or revoked API key."),
            "403": error(
              "The merchant is suspended, is the arbiter's account, or has no settings (no payout address) yet."
            ),
            "422": error(
              "Invalid fields (`issues`); bad `Idempotency-Key`; the key reused with another body; amount too small (`minimum`)."
            ),
            "429": error(
              "More than 60 calls per minute for the merchant, or 1,000 open (`created`) payments (defaults; the gateway may set others)."
            ),
            "503": error(
              "Gateway not configured: no valid arbiter-signed fee settings, no `ADMIN_PUBKEY`, or (production) no `APP_URL`."
            ),
            "500": {
              description:
                "Unexpected error (e.g. the Arkade operator is unreachable). Retry with the same `Idempotency-Key`.",
            },
          },
        },
      },
      "/api/v1/payments/{id}": {
        get: {
          operationId: "getPayment",
          summary: "Get a payment",
          description:
            "One of your payments, as the watcher last saw it. Use it as a fallback to webhooks (poll every 30–60 s while you wait).",
          tags: ["Payments"],
          security: [{ apiKey: [] }],
          parameters: [paymentIdParam],
          responses: {
            "200": json(ref("Payment"), "The payment."),
            "401": error("Missing, malformed, unknown or revoked API key."),
            "403": error("The merchant is suspended, or is the arbiter's account."),
            "404": error("Unknown id, or another merchant's payment."),
            "409": error(
              "The stored payment is not the one you created (its merchant, amount or order was changed): do not use it."
            ),
            "429": error("More than 600 `/api/v1` calls per minute from one IP address."),
          },
        },
      },
      "/api/pay/{id}": {
        get: {
          operationId: "getCheckoutView",
          summary: "Checkout view",
          description:
            "What the hosted checkout shows and verifies, for whoever has the payment link: send the token of its fragment (`#c=<pin>.<token>`) in the `x-payment-access` header. With the id alone the answer is the limited view: status, amount, expiry and the merchant's name. Never contains the webhook URL, metadata or idempotency key.",
          tags: ["Public"],
          parameters: [
            paymentIdParam,
            {
              name: "x-payment-access",
              in: "header",
              required: false,
              description: "The token of the payment link: the 32 hex characters after the dot.",
              schema: { type: "string", pattern: "^[0-9a-f]{32}$" },
            },
          ],
          responses: {
            "200": json(
              { oneOf: [ref("CheckoutView"), ref("LimitedCheckoutView")] },
              "The checkout view, limited without a valid token (`limited: true`)."
            ),
            "404": error("Unknown or malformed id."),
            "409": error("The payment's record was changed after its creation: it cannot be paid."),
            "429": error("More than 240 calls per minute from one IP address."),
          },
        },
      },
      "/api/pay/{id}/sync": {
        post: {
          operationId: "syncPayment",
          summary: "Sync a payment now",
          description:
            "Reads this payment's coins from the Arkade indexer now (the same logic as the 15-minute tick) and answers its status. Writes status changes and their webhook events; never submits a spend. The indexer is read at most once every 3 seconds per payment: a call within them, or whose read failed, answers the stored status with `read: false` and `retryAfterMs`. Also available as GET. Rate limit: 30 calls per minute per client IP.",
          tags: ["Public"],
          parameters: [paymentIdParam],
          responses: {
            "200": json(ref("SyncResult"), "The status after the sync."),
            "404": error("Unknown or malformed id."),
            "429": error("Rate limit."),
          },
        },
        get: {
          operationId: "syncPaymentGet",
          summary: "Sync a payment now (GET)",
          description: "Same as the POST.",
          tags: ["Public"],
          parameters: [paymentIdParam],
          responses: {
            "200": json(ref("SyncResult"), "The status after the sync."),
            "404": error("Unknown or malformed id."),
            "429": error("Rate limit."),
          },
        },
      },
      "/api/public/config": {
        get: {
          operationId: "getPublicConfig",
          summary: "Gateway configuration",
          description:
            "The arbiter key (pin it once: `verifyPaymentEvent` needs it), the arbiter-signed fee settings, the network and the contract timing in seconds.",
          tags: ["Public"],
          responses: {
            "200": json(ref("PublicConfig"), "The public configuration."),
            "429": error("Rate limit."),
          },
        },
      },
    },
    webhooks: webhooks(),
    components: {
      securitySchemes: {
        apiKey: {
          type: "http",
          scheme: "bearer",
          bearerFormat: "sk_…",
          description:
            "An API key created on the dashboard's API keys page: `Authorization: Bearer sk_…`.",
        },
      },
      schemas: componentSchemas(),
    },
  };
}
