import { apiError } from "@/lib/api-route";
import { requireAdminRoute } from "@/lib/auth/session";
import { listAdminMerchants } from "@/lib/backend/query-admin-merchants";
import { adminMerchantsQuerySchema } from "@/validators";

// GET /api/admin/merchants?page=N — every merchant, newest first (admin session).
export async function GET(request: Request) {
  const auth = await requireAdminRoute();
  if (!auth.ok) return auth.response;
  const parsed = adminMerchantsQuerySchema.safeParse(
    Object.fromEntries(new URL(request.url).searchParams)
  );
  if (!parsed.success) return apiError(422, "Invalid query");
  return Response.json(await listAdminMerchants(parsed.data.page), {
    headers: { "Cache-Control": "no-store" },
  });
}
