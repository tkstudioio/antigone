import { db } from "@/db";
import { registerSchema } from "@/validators";
import { signedRoute } from "@/lib/auth/signed-route";

// Registration is signed with the same v2 envelope as every other mutation; the signer is the
// `pubkey` inside the body (no session exists yet). A replayed old registration is rejected by the
// unique nonce, so it can no longer revert a username.
export const POST = signedRoute({
  schema: registerSchema,
  signer: "body-pubkey",
  // Throttles account-creation spam per client IP, before the signed action is stored
  // (best-effort; in-memory like the rest of the rate limiter).
  rateLimit: { name: "register", limit: 5, windowMs: 60_000 },
  handler: async ({ payload }) => {
    const { pubkey, username } = payload;

    try {
      const saved = await db.account.upsert({
        where: { pubkey },
        create: { pubkey, username },
        update: { username },
      });

      return Response.json(saved);
    } catch (error) {
      console.error("[register] account upsert failed", error);
      return Response.json({ error: "Database error" }, { status: 500 });
    }
  },
});
