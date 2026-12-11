import { apiError } from "@/lib/api-route";
import { requireSessionRoute } from "@/lib/auth/session";
import { listMerchantPayments } from "@/lib/backend/query-payments";
import { merchantPaymentsQuerySchema } from "@/validators/payments";

// GET /api/merchant/payments?page=N&status=S&search=Q — the session merchant's payments, newest
// first. `status` is one payment status or `all`; `search` matches id, reference and description.
export async function GET(request: Request) {
  const auth = await requireSessionRoute();
  if (!auth.ok) return auth.response;
  const parsed = merchantPaymentsQuerySchema.safeParse(
    Object.fromEntries(new URL(request.url).searchParams)
  );
  if (!parsed.success) return apiError(422, "Invalid query");
  const result = await listMerchantPayments(auth.session.user.pubkey, parsed.data);
  return Response.json(result, { headers: { "Cache-Control": "no-store" } });
}
