import { signedRoute } from "@/lib/auth/signed-route";
import { revokeApiKey } from "@/lib/backend/mutations-api-keys";
import { revokeApiKeySchema } from "@/validators";

export const POST = signedRoute({
  schema: revokeApiKeySchema,
  signer: "session",
  handler: async ({ pubkey, params }) => {
    const id = Number(params.id);
    if (!Number.isSafeInteger(id) || !(await revokeApiKey(pubkey, id))) {
      return Response.json({ error: "API key not found" }, { status: 404 });
    }
    return Response.json({ ok: true });
  },
});
