import { apiError } from "@/lib/api-route";
import { requireAdminRoute } from "@/lib/auth/session";
import { listAdminDisputes } from "@/lib/backend/query-admin-disputes";
import { adminDisputesQuerySchema } from "@/validators";

// GET /api/admin/disputes?page=N&filter=disputed|attention — by arbitration deadline (admin session).
export async function GET(request: Request) {
  const auth = await requireAdminRoute();
  if (!auth.ok) return auth.response;
  const parsed = adminDisputesQuerySchema.safeParse(
    Object.fromEntries(new URL(request.url).searchParams)
  );
  if (!parsed.success) return apiError(422, "Invalid query");
  return Response.json(await listAdminDisputes(parsed.data.page, parsed.data.filter), {
    headers: { "Cache-Control": "no-store" },
  });
}
