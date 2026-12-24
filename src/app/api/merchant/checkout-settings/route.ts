import { signedRoute } from "@/lib/auth/signed-route";
import { saveCheckoutSettings } from "@/lib/backend/mutations-merchant";
import { getMerchantSettings } from "@/lib/backend/query-merchant";
import { merchantCheckoutSettingsSchema } from "@/validators";

// The defaults of new payments: link lifetime and return URLs. Its own signed action: the payout settings body the
// checkout verifies must stay exactly `{ displayName, payoutAddress }`.
export const PUT = signedRoute({
  schema: merchantCheckoutSettingsSchema,
  signer: "session",
  handler: async ({ pubkey, payload, action }) => {
    if (!(await saveCheckoutSettings(pubkey, payload, action.id))) {
      return Response.json({ error: "Save your business settings first" }, { status: 409 });
    }
    return Response.json(await getMerchantSettings(pubkey));
  },
});
