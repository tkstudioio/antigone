import { apiError } from "@/lib/api-route";
import { requireSessionRoute } from "@/lib/auth/session";
import { lookupMerchantPaymentsByTxids } from "@/lib/backend/query-wallet";
import { walletPaymentsQuerySchema } from "@/validators/wallet";

// GET /api/merchant/wallet/payments?txids=a,b,c — which of these Arkade transaction ids belong to a
// payment of the session merchant: `{ data: [{ txid, id, description, reference, status }] }`. The
// wallet page uses it to label a payout with its payment.
export async function GET(request: Request) {
  const auth = await requireSessionRoute();
  if (!auth.ok) return auth.response;
  const parsed = walletPaymentsQuerySchema.safeParse(
    Object.fromEntries(new URL(request.url).searchParams)
  );
  if (!parsed.success) return apiError(422, "Invalid query");
  const data = await lookupMerchantPaymentsByTxids(auth.session.user.pubkey, parsed.data.txids);
  return Response.json({ data }, { headers: { "Cache-Control": "no-store" } });
}
