import { requireAdminRoute } from "@/lib/auth/session";
import { signedRoute } from "@/lib/auth/signed-route";
import { saveAdminSettings } from "@/lib/backend/mutations-settings";
import { getSettingsRow } from "@/lib/backend/query-settings";
import { adminSettingsSchema } from "@/validators";

// The stored fee plus the signed record that carries the fee address, for the browser to verify.
export async function GET() {
  const auth = await requireAdminRoute();
  if (!auth.ok) return auth.response;
  return Response.json(await getSettingsRow(), { headers: { "Cache-Control": "no-store" } });
}

// The signed body is the evidence of the whole fee state, so every save sends all fields.
export const PUT = signedRoute({
  schema: adminSettingsSchema,
  signer: "admin",
  handler: async ({ payload, action }) => {
    await saveAdminSettings(payload, action.id);
    return Response.json(await getSettingsRow());
  },
});
