import { apiError } from "@/lib/api-route";
import { clientIp, consumeRateLimit } from "@/lib/auth/rate-limit";
import { syncPublicPayment } from "@/lib/backend/mutations-sync";
import { isPaymentId } from "@/lib/contract/payment-ref";

// Per client IP (else per payment, local development): each call reads the indexer.
const LIMIT = { limit: 30, windowMs: 60_000 };

type Context = { params: Promise<{ id: string }> };

// GET|POST /api/pay/:id/sync — anyone holding the payment link asks the server to read this
// payment's coins from the indexer now (the same logic as the tick) instead of waiting for it.
// No input but the id and no signature (the proxy lets this POST through unsigned); the answer
// is the public status only. A payment read in the last seconds, or that cannot move any more, is
// answered from the database (`syncPublicPayment`): `read` says which, `retryAfterMs` when to ask again.
async function handle(request: Request, { params }: Context) {
  const { id } = await params;
  const ip = clientIp(request);
  const bucket = `sync:${ip ? `ip:${ip}` : `id:${id}`}`;
  if (!(await consumeRateLimit(bucket, LIMIT.limit, LIMIT.windowMs))) {
    return apiError(429, "Too many requests. Try again shortly.");
  }
  if (!isPaymentId(id)) return apiError(404, "Payment not found");
  // A transition this call wins writes its webhook event with it; the next tick delivers it.
  const synced = await syncPublicPayment(id);
  if (!synced) return apiError(404, "Payment not found");
  return Response.json({ id, ...synced }, { headers: { "Cache-Control": "no-store" } });
}

export const GET = handle;
export const POST = handle;
