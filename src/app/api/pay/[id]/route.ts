import { apiError } from "@/lib/api-route";
import { getCheckoutView } from "@/lib/backend/query-checkout";

// GET /api/pay/:id — the public checkout view (anyone holding the payment link). Nothing private:
// see `CheckoutView`. The buyer's browser verifies everything about funds itself.
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const view = await getCheckoutView(id);
  if (!view) return apiError(404, "Payment not found");
  return Response.json(view);
}
