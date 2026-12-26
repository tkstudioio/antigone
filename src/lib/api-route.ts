import "server-only";

import { authenticateApiKey } from "@/lib/api-keys";
import { ARBITER_NOT_MERCHANT, isArbiterKey } from "@/lib/backend/admin-key";
import { clientIp, consumeRateLimit } from "@/lib/auth/rate-limit";

/**
 * `/api/v1` calls per minute and client IP, counted before the key is looked up (a made-up key
 * costs a query too). Far above the creation budget of one merchant, as integrators share egress.
 */
export const API_REQUESTS_PER_IP_PER_MINUTE = 600;

export function apiError(status: number, error: string, extra: Record<string, unknown> = {}) {
  return Response.json({ error, ...extra }, { status });
}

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
