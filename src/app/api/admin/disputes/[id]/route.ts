import { apiError } from "@/lib/api-route";
import { requireAdminRoute } from "@/lib/auth/session";
import { getAdminDispute } from "@/lib/backend/query-admin-disputes";

// GET /api/admin/disputes/:id — a payment that is or was disputed, or is swept or unrolled (admin session);
// anything else is a 404.
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAdminRoute();
  if (!auth.ok) return auth.response;
  const { id } = await params;
  const dispute = await getAdminDispute(id);
  if (!dispute) return apiError(404, "Dispute not found");
  return Response.json(dispute, { headers: { "Cache-Control": "no-store" } });
}
