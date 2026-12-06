import { signedRoute } from "@/lib/auth/signed-route";
import { saveMerchantWebhook } from "@/lib/backend/mutations-merchant";
import { getMerchantSettings } from "@/lib/backend/query-merchant";
import { merchantWebhookSchema } from "@/validators";

// Its own signed action, so the settings evidence shown to buyers never reveals the webhook URL.
export const PUT = signedRoute({
  schema: merchantWebhookSchema,
  signer: "session",
  handler: async ({ pubkey, payload, action }) => {
    if (!(await saveMerchantWebhook(pubkey, payload, action.id))) {
      return Response.json({ error: "Save your business settings first" }, { status: 409 });
    }
    return Response.json(await getMerchantSettings(pubkey));
  },
});
