import { signedRoute } from "@/lib/auth/signed-route";
import { saveCheckoutSettings } from "@/lib/backend/mutations-merchant";
import { getMerchantSettings } from "@/lib/backend/query-merchant";
import { FIAT_PRICING_ENABLED } from "@/lib/fiat-pricing";
import { merchantCheckoutSettingsSchema } from "@/validators";
import { PRICING_UNAVAILABLE } from "@/validators/payments";

// The defaults of new payments: link lifetime, return URLs and currency. Its own signed action: the payout settings
// body the checkout verifies must stay exactly `{ displayName, payoutAddress }`.
export const PUT = signedRoute({
  schema: merchantCheckoutSettingsSchema,
  signer: "session",
  handler: async ({ pubkey, payload, action }) => {
    if (payload.defaultCurrency && !FIAT_PRICING_ENABLED) {
      return Response.json({ error: PRICING_UNAVAILABLE }, { status: 422 });
    }
    if (!(await saveCheckoutSettings(pubkey, payload, action.id))) {
      return Response.json({ error: "Save your business settings first" }, { status: 409 });
    }
    return Response.json(await getMerchantSettings(pubkey));
  },
});
