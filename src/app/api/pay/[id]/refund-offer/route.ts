import { apiError } from "@/lib/api-route";
import { clientIp, consumeRateLimit } from "@/lib/auth/rate-limit";
import { getPublicRefundOffer } from "@/lib/backend/query-checkout";
import { isPaymentId } from "@/lib/contract/payment-ref";

// Per client IP: the receipt reads it when the view says there is an offer.
const LIMIT = { limit: 60, windowMs: 60_000 };
const NO_STORE = { headers: { "Cache-Control": "no-store" } };

// GET /api/pay/:id/refund-offer — the merchant's signed half of a partial refund, for the buyer's
// receipt to rebuild and co-sign (anyone holding the payment link may read it: it is only the
// merchant's signatures, useless without the buyer's). 404 when there is no offer.
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ip = clientIp(request);
  if (ip && !(await consumeRateLimit(`refund-offer:ip:${ip}`, LIMIT.limit, LIMIT.windowMs))) {
    return apiError(429, "Too many requests. Try again shortly.");
  }
  const offer = isPaymentId(id) ? await getPublicRefundOffer(id) : null;
  if (!offer) return apiError(404, "No refund offer");
  return Response.json(offer, NO_STORE);
}
