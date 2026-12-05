import { requireSessionRoute } from "@/lib/auth/session";
import { signedRoute } from "@/lib/auth/signed-route";
import { saveMerchantSettings } from "@/lib/backend/mutations-merchant";
import { getMerchantSettings } from "@/lib/backend/query-merchant";
import { merchantSettingsSchema } from "@/validators";

export async function GET() {
  const auth = await requireSessionRoute();
  if (!auth.ok) return auth.response;
  return Response.json(await getMerchantSettings(auth.session.user.pubkey));
}

// The signed body is the evidence of the whole settings state, so every save sends all fields.
export const PUT = signedRoute({
  schema: merchantSettingsSchema,
  signer: "session",
  handler: async ({ pubkey, payload, action }) => {
    await saveMerchantSettings(pubkey, payload, action.id);
    return Response.json(await getMerchantSettings(pubkey));
  },
});
