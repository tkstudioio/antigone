import { requireSessionRoute } from "@/lib/auth/session";
import { signedRoute } from "@/lib/auth/signed-route";
import { createApiKey } from "@/lib/backend/mutations-api-keys";
import { listApiKeys } from "@/lib/backend/query-api-keys";
import { MAX_ACTIVE_API_KEYS, createApiKeySchema } from "@/validators";

export async function GET() {
  const auth = await requireSessionRoute();
  if (!auth.ok) return auth.response;
  const keys = await listApiKeys(auth.session.user.pubkey);
  return Response.json({ keys }, { headers: { "Cache-Control": "no-store" } });
}

// The signed body is just `{ name }`, so the stored evidence never contains the secret.
export const POST = signedRoute({
  schema: createApiKeySchema,
  signer: "session",
  handler: async ({ pubkey, payload }) => {
    const key = await createApiKey(pubkey, payload.name);
    if (!key) {
      return Response.json(
        { error: `At most ${MAX_ACTIVE_API_KEYS} active keys: revoke one first` },
        { status: 409 }
      );
    }
    return Response.json(key, { status: 201 });
  },
});
