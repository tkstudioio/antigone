import { signedRoute } from "@/lib/auth/signed-route";
import { getWebhookSecret } from "@/lib/backend/query-merchant";
import { revealWebhookSecretSchema } from "@/validators";

// POST /api/merchant/webhook-secret/reveal: the only place the secret leaves the server. Signed by
// the merchant key, not a session GET: a stolen or forged session cookie must not be enough to read
// what webhooks are signed with. The request leaves a `SignedAction` row (without its body).
export const POST = signedRoute({
  schema: revealWebhookSecretSchema,
  signer: "session",
  storeBody: false,
  rateLimit: { name: "webhook-secret", limit: 10, windowMs: 60_000 },
  handler: async ({ pubkey }) =>
    Response.json(
      { secret: await getWebhookSecret(pubkey) },
      { headers: { "Cache-Control": "no-store" } }
    ),
});
