import { apiError, requireApiKey } from "@/lib/api-route";
import { consumeRateLimit } from "@/lib/auth/rate-limit";
import {
  IdempotencyConflictError,
  MerchantNotReadyError,
  PaymentAmountTooSmallError,
  TooManyOpenPaymentsError,
  createPayment,
} from "@/lib/backend/mutations-payments";
import { GatewayNotConfiguredError } from "@/lib/backend/query-settings";
import { config } from "@/lib/config";
import { PaymentAlteredError } from "@/lib/crypto/payment-seal";
import { FIAT_PRICING_ENABLED } from "@/lib/fiat-pricing";
import {
  PRICING_UNAVAILABLE,
  createPaymentSchema,
  idempotencyKeySchema,
} from "@/validators/payments";

// POST /api/v1/payments — create a payment (API-key auth, optional `Idempotency-Key`).
// 201 for a new payment, 200 when the idempotency key replays an existing one. 429 past the
// merchant's calls per minute (all its keys together, replays included) or its open links.
export async function POST(request: Request) {
  const auth = await requireApiKey(request);
  if (!auth.ok) return auth.response;
  const bucket = `api-create-payment:${auth.merchantPubkey}`;
  if (!(await consumeRateLimit(bucket, config.apiPaymentsPerMinute, 60_000))) {
    return apiError(429, "Too many payments created. Try again in a minute.");
  }

  const rawKey = request.headers.get("idempotency-key");
  const key = rawKey === null ? undefined : idempotencyKeySchema.safeParse(rawKey);
  if (key && !key.success) {
    return apiError(422, "Idempotency-Key must be 1 to 255 characters");
  }

  let json: unknown;
  try {
    json = await request.json();
  } catch {
    return apiError(400, "The request body must be valid JSON");
  }
  const parsed = createPaymentSchema.safeParse(json);
  if (!parsed.success) {
    return apiError(422, "Invalid payment request", {
      issues: parsed.error.issues.map((issue) => ({
        path: issue.path.join("."),
        message: issue.message,
      })),
    });
  }

  // Before the replay lookup: with the feature off no `price` is answered.
  if (parsed.data.price && !FIAT_PRICING_ENABLED) return apiError(422, PRICING_UNAVAILABLE);

  try {
    const { payment, created } = await createPayment(auth.merchantPubkey, parsed.data, key?.data);
    return Response.json(payment, { status: created ? 201 : 200 });
  } catch (error) {
    if (error instanceof MerchantNotReadyError) return apiError(403, error.message);
    if (error instanceof TooManyOpenPaymentsError) return apiError(429, error.message);
    if (error instanceof PaymentAmountTooSmallError) {
      return apiError(422, error.message, { minimum: error.minimum });
    }
    if (error instanceof IdempotencyConflictError) return apiError(422, error.message);
    // Only a replay reads a stored payment.
    if (error instanceof PaymentAlteredError) return apiError(409, error.message);
    if (error instanceof GatewayNotConfiguredError) return apiError(503, error.message);
    throw error;
  }
}
