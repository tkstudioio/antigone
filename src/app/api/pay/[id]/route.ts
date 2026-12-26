import { apiError, hasPaymentAccess, paymentResponse } from "@/lib/api-route";
import { clientIp, consumeRateLimit } from "@/lib/auth/rate-limit";
import { getCheckoutView, getLimitedCheckoutView } from "@/lib/backend/query-checkout";

// Per client IP: a pay page polls every 10 s, and a shop's customers may share one address.
const LIMIT = { limit: 240, windowMs: 60_000 };

// GET /api/pay/:id — the checkout view for whoever holds the payment link (its token in the
// `x-payment-access` header, `link-pin.ts`): see `CheckoutView`. With the id alone, only
// `LimitedCheckoutView`: a copy of the database has every id. The buyer reads it with its key at `…/read`. The buyer's browser verifies everything about funds itself.
// Never cached: the page reads it again right after the buyer's own actions (registration,
// release, report), and no cached copy could be purged then.
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ip = clientIp(request);
  if (ip && !(await consumeRateLimit(`pay-view:ip:${ip}`, LIMIT.limit, LIMIT.windowMs))) {
    return apiError(429, "Too many requests. Try again shortly.");
  }
  return paymentResponse(
    hasPaymentAccess(request, id) ? getCheckoutView(id) : getLimitedCheckoutView(id)
  );
}
