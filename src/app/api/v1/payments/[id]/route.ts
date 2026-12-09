import { apiError, requireApiKey } from "@/lib/api-route";
import { getPaymentForMerchant } from "@/lib/backend/query-payments";

// GET /api/v1/payments/:id — a payment of the authenticated merchant; anyone else's is a 404.
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireApiKey(request);
  if (!auth.ok) return auth.response;

  const { id } = await params;
  const payment = await getPaymentForMerchant(auth.merchantPubkey, id);
  if (!payment) return apiError(404, "Payment not found");
  return Response.json(payment);
}
