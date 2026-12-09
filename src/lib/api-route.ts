import "server-only";

import { authenticateApiKey } from "@/lib/api-keys";

export function apiError(status: number, error: string, extra: Record<string, unknown> = {}) {
  return Response.json({ error, ...extra }, { status });
}

/**
 * Bearer-API-key gate of the public `/api/v1` routes. 401 for a missing, malformed, unknown or
 * revoked key; 403 for the key of a suspended merchant.
 */
export async function requireApiKey(
  request: Request
): Promise<{ ok: true; merchantPubkey: string } | { ok: false; response: Response }> {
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
  return { ok: true, merchantPubkey: auth.merchantPubkey };
}
