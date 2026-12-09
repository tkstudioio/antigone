import { apiError } from "@/lib/api-route";
import { requireSessionRoute } from "@/lib/auth/session";
import { getMerchantPaymentDetail } from "@/lib/backend/query-payments";

// GET /api/merchant/payments/:id — one payment of the session merchant with the evidence its
// browser verifies (contract parameters, signed payout and fee actions, the buyer's signed
// release). Another merchant's payment is a 404.
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireSessionRoute();
  if (!auth.ok) return auth.response;
  const { id } = await params;
  const payment = await getMerchantPaymentDetail(auth.session.user.pubkey, id);
  if (!payment) return apiError(404, "Payment not found");
  return Response.json(payment, { headers: { "Cache-Control": "no-store" } });
}
