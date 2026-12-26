import { createFromSource } from "fumadocs-core/search/server";
import { apiError } from "@/lib/api-route";
import { clientIp, localRateLimit } from "@/lib/auth/rate-limit";
import { source } from "@/lib/docs/source";

/** Longest query string served: the work of a search grows with it. */
const MAX_QUERY_LENGTH = 300;
// In memory only, per instance: a search costs no database.
const LIMIT = { limit: 120, windowMs: 60_000 };

const search = createFromSource(source, { language: "english" });

// GET /api/docs/search?query=… — full-text search of the integration docs (`/docs`), public and
// read-only, built from the same pages the docs render.
export async function GET(request: Request) {
  const ip = clientIp(request);
  if (ip && !localRateLimit(`docs-search:ip:${ip}`, LIMIT.limit, LIMIT.windowMs)) {
    return apiError(429, "Too many requests. Try again shortly.");
  }
  if (new URL(request.url).search.length > MAX_QUERY_LENGTH) {
    return apiError(414, "Query too long");
  }
  return search.GET(request);
}
