import { apiError } from "@/lib/api-route";
import { clientIp, consumeRateLimit } from "@/lib/auth/rate-limit";
import { getCheckoutView } from "@/lib/backend/query-checkout";
import { isPaymentId } from "@/lib/contract/payment-ref";

// Per client IP: a pay page polls every 10 s, and a shop's customers may share one address.
const LIMIT = { limit: 240, windowMs: 60_000 };
const NO_STORE = { headers: { "Cache-Control": "no-store" } };

// GET /api/pay/:id — the public checkout view (anyone holding the payment link). Nothing private:
// see `CheckoutView`. The buyer's browser verifies everything about funds itself.
// Never cached: the page reads it again right after the buyer's own actions (registration,
// release, report), and no cached copy could be purged then.
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ip = clientIp(request);
  if (ip && !(await consumeRateLimit(`pay-view:ip:${ip}`, LIMIT.limit, LIMIT.windowMs))) {
    return apiError(429, "Too many requests. Try again shortly.");
  }
  const view = isPaymentId(id) ? await getCheckoutView(id) : null;
  if (!view) return apiError(404, "Payment not found");
  return Response.json(view, NO_STORE);
}
