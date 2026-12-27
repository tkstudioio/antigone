import { apiError } from "@/lib/api-route";
import { clientIp, localRateLimit } from "@/lib/auth/rate-limit";
import { getPublicConfig } from "@/lib/backend/query-settings";
import { config } from "@/lib/config";
import { memoize } from "@/lib/memoize";

// The same for everyone and rarely changed: shared by the CDN (`s-maxage`) and by each instance, so
// a fee change shows within about two and a half minutes. Nothing depends on it being newer: a
// payment's fee settings are frozen with it and travel in its own view.
const CACHE_CONTROL = "public, max-age=0, s-maxage=60, stale-while-revalidate=60";
const INSTANCE_TTL_MS = 30_000;
// Per instance only: a shared counter would cost the query the caches save.
const LIMIT = { limit: 120, windowMs: 60_000 };

const publicConfig = memoize(() => getPublicConfig(config.network), INSTANCE_TTL_MS);

// Unauthenticated and free of secrets: the arbiter key and the signed fee-address action are what
// the buyer's browser needs to verify the fee script of a payment (the server cannot swap it).
export async function GET(request: Request) {
  const ip = clientIp(request);
  if (ip && !localRateLimit(`public-config:ip:${ip}`, LIMIT.limit, LIMIT.windowMs)) {
    return apiError(429, "Too many requests. Try again shortly.");
  }
  return Response.json(await publicConfig(), { headers: { "Cache-Control": CACHE_CONTROL } });
}
