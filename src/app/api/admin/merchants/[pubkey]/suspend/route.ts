import { signedRoute } from "@/lib/auth/signed-route";
import { setMerchantSuspended } from "@/lib/backend/mutations-admin-merchants";
import { pubkeySchema, suspendMerchantSchema } from "@/validators";

export const POST = signedRoute({
  schema: suspendMerchantSchema,
  signer: "admin",
  handler: async ({ params, payload }) => {
    const pubkey = pubkeySchema.safeParse(params.pubkey);
    if (!pubkey.success || !(await setMerchantSuspended(pubkey.data, payload.suspended))) {
      return Response.json({ error: "Merchant not found" }, { status: 404 });
    }
    return Response.json({ ok: true });
  },
});
