import { paymentResponse, requireApiKey } from "@/lib/api-route";
import { getPaymentForMerchant } from "@/lib/backend/query-payments";

// GET /api/v1/payments/:id — a payment of the authenticated merchant; anyone else's is a 404.
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireApiKey(request);
  if (!auth.ok) return auth.response;

  const { id } = await params;
  return paymentResponse(getPaymentForMerchant(auth.merchantPubkey, id));
}
