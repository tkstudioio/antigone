import { requireSessionRoute } from "@/lib/auth/session";
import { signedRoute } from "@/lib/auth/signed-route";
import { saveMerchantSettings } from "@/lib/backend/mutations-merchant";
import { getMerchantSettings } from "@/lib/backend/query-merchant";
import { merchantSettingsSchema } from "@/validators";

// Returns the stored columns plus BOTH signed records (settings and webhook) for the browser to verify.
export async function GET() {
  const auth = await requireSessionRoute();
  if (!auth.ok) return auth.response;
  return Response.json(await getMerchantSettings(auth.session.user.pubkey));
}

// The signed body is the evidence of the whole public settings state, so every save sends all
// fields. The webhook URL is NOT part of it (see `PUT /api/merchant/webhook`).
// Signer `merchant`: the dashboard (session) or the mobile app, which picks the wallet POS payments
// go to and signs with the merchant key itself (`x-request-pubkey`, a registered merchant only).
export const PUT = signedRoute({
  schema: merchantSettingsSchema,
  signer: "merchant",
  handler: async ({ pubkey, payload, action }) => {
    await saveMerchantSettings(pubkey, payload, action.id);
    return Response.json(await getMerchantSettings(pubkey));
  },
});
