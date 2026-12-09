import { apiError } from "@/lib/api-route";
import { requireSessionRoute } from "@/lib/auth/session";
import { listWebhookDeliveries } from "@/lib/backend/query-webhooks";
import { webhookDeliveriesQuerySchema } from "@/validators";

// GET /api/merchant/webhook-deliveries?page=N — the session merchant's webhook events, newest
// first, with their delivery state and last attempt. Never the payload nor the secret.
export async function GET(request: Request) {
  const auth = await requireSessionRoute();
  if (!auth.ok) return auth.response;
  const parsed = webhookDeliveriesQuerySchema.safeParse(
    Object.fromEntries(new URL(request.url).searchParams)
  );
  if (!parsed.success) return apiError(422, "Invalid page");
  const result = await listWebhookDeliveries(auth.session.user.pubkey, parsed.data);
  return Response.json(result, { headers: { "Cache-Control": "no-store" } });
}
