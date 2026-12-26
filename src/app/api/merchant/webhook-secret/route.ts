import { signedRoute } from "@/lib/auth/signed-route";
import { rotateWebhookSecret } from "@/lib/backend/mutations-merchant";
import { rotateWebhookSecretSchema } from "@/validators";

// POST /api/merchant/webhook-secret: rotate. Revealing it is its own signed route (`./reveal`).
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
