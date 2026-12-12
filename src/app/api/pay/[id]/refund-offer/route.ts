import { apiError } from "@/lib/api-route";
import { getPublicRefundOffer } from "@/lib/backend/query-checkout";

// GET /api/pay/:id/refund-offer — the merchant's signed half of a partial refund, for the buyer's
// receipt to rebuild and co-sign (anyone holding the payment link may read it: it is only the
// merchant's signatures, useless without the buyer's). 404 when there is no offer.
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const offer = await getPublicRefundOffer(id);
  if (!offer) return apiError(404, "No refund offer");
  return Response.json(offer);
}
