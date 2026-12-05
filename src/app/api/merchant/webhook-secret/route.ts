import { requireSessionRoute } from "@/lib/auth/session";
import { signedRoute } from "@/lib/auth/signed-route";
import { rotateWebhookSecret } from "@/lib/backend/mutations-merchant";
import { getWebhookSecret } from "@/lib/backend/query-merchant";
import { rotateWebhookSecretSchema } from "@/validators";

// The only place the secret is ever revealed (session-authenticated).
export async function GET() {
  const auth = await requireSessionRoute();
  if (!auth.ok) return auth.response;
  const secret = await getWebhookSecret(auth.session.user.pubkey);
  return Response.json({ secret }, { headers: { "Cache-Control": "no-store" } });
}

export const POST = signedRoute({
  schema: rotateWebhookSecretSchema,
  signer: "session",
  handler: async ({ pubkey }) => {
    if (!(await rotateWebhookSecret(pubkey))) {
      return Response.json({ error: "Set a webhook URL first" }, { status: 409 });
    }
    return Response.json({ ok: true });
  },
});
