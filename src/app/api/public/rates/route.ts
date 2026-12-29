import { apiError } from "@/lib/api-route";
import { clientIp, localRateLimit } from "@/lib/auth/rate-limit";
import { currentQuotes } from "@/lib/backend/rates";
import type { RateSymbol, SignedQuote } from "@/lib/rate/quote";

// The same for everyone: shared by the CDN for 10 s. An empty answer (DIA unreachable) is never
// cached, and there is no `stale-while-revalidate`: an old price is worth nothing.
const CACHE_CONTROL = "public, max-age=0, s-maxage=10";
// Per instance only: a shared counter would cost the query the cache saves.
const LIMIT = { limit: 120, windowMs: 60_000 };
const SYMBOLS: RateSymbol[] = ["BTC/USD", "EUR/USD"];

// Unauthenticated: DIA's signed quotes, which the browser verifies itself. It answers whether or not
// fiat pricing is enabled: payments already priced in a currency keep needing them.
export async function GET(request: Request) {
  const ip = clientIp(request);
  if (ip && !localRateLimit(`public-rates:ip:${ip}`, LIMIT.limit, LIMIT.windowMs)) {
    return apiError(429, "Too many requests. Try again shortly.");
  }
  // One symbol at a time, so that one that cannot be read does not take the other with it.
  const read = await Promise.all(SYMBOLS.map((symbol) => currentQuotes([symbol])));
  const quotes: SignedQuote[] = read.flatMap((quote) => quote ?? []);
  return Response.json(
    { quotes },
    { headers: { "Cache-Control": quotes.length ? CACHE_CONTROL : "no-store" } }
  );
}
