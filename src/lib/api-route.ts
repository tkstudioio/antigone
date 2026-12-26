import "server-only";

import { authenticateApiKey } from "@/lib/api-keys";
import { ARBITER_NOT_MERCHANT, isArbiterKey } from "@/lib/backend/admin-key";
import { clientIp, consumeRateLimit } from "@/lib/auth/rate-limit";
import { PaymentAlteredError, isPaymentAccessToken } from "@/lib/crypto/payment-seal";
import { PAYMENT_ACCESS_HEADER } from "@/lib/link-pin";

/**
 * `/api/v1` calls per minute and client IP, counted before the key is looked up (a made-up key
 * costs a query too). Far above the creation budget of one merchant, as integrators share egress.
 */
export const API_REQUESTS_PER_IP_PER_MINUTE = 600;

export function apiError(status: number, error: string, extra: Record<string, unknown> = {}) {
  return Response.json({ error, ...extra }, { status });
}

/**
 * A payment as JSON (never cached), 404 for null, and 409 when its stored terms are not the ones it was
 * created with: somebody changed the database.
 */
export async function paymentResponse(read: Promise<object | null>): Promise<Response> {
  try {
    const payment = await read;
    if (!payment) return apiError(404, "Payment not found");
    return Response.json(payment, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof PaymentAlteredError) return apiError(409, error.message);
    throw error;
  }
}

/**
 * Whether the request carries the access token of the payment's link: what lets somebody without an account
 * read the order, or become its buyer. Knowing the payment id is not enough.
 */
export const hasPaymentAccess = (request: Request, paymentId: string): boolean =>
  isPaymentAccessToken(
    paymentId,
    request.headers.get(PAYMENT_ACCESS_HEADER)?.toLowerCase() ?? null
  );

/**
 * Bearer-API-key gate of the public `/api/v1` routes. 401 for a missing, malformed, unknown or
 * revoked key; 403 for the key of a suspended merchant or of the arbiter (who cannot be a merchant);
 * 429 past the per-IP budget.
 */
export async function requireApiKey(
  request: Request
): Promise<{ ok: true; merchantPubkey: string } | { ok: false; response: Response }> {
  const ip = clientIp(request);
  if (ip && !(await consumeRateLimit(`api:ip:${ip}`, API_REQUESTS_PER_IP_PER_MINUTE, 60_000))) {
    return { ok: false, response: apiError(429, "Too many requests. Try again shortly.") };
  }
  const auth = await authenticateApiKey(request.headers.get("authorization"));
  if (!auth) {
    return {
      ok: false,
      response: Response.json(
        { error: "Missing, invalid or revoked API key" },
        { status: 401, headers: { "WWW-Authenticate": "Bearer" } }
      ),
    };
  }
  if (auth.suspended) {
    return { ok: false, response: apiError(403, "This merchant account is suspended") };
  }
  if (isArbiterKey(auth.merchantPubkey)) {
    return { ok: false, response: apiError(403, ARBITER_NOT_MERCHANT) };
  }
  return { ok: true, merchantPubkey: auth.merchantPubkey };
}
