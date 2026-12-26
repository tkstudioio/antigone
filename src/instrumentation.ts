import { nextAuthSecret } from "@/lib/config";

/**
 * Runs once when a server instance starts (Next skips it during `next build`). Settings the app must
 * not serve without are checked here: a throw makes every request of the instance fail.
 */
export async function register() {
  nextAuthSecret();
  // Every signed request, payment and webhook event is written encrypted: without the key nothing works,
  // and better at start than payment by payment. Imported here: it needs Node's crypto.
  if (process.env.NODE_ENV === "production" && process.env.NEXT_RUNTIME === "nodejs") {
    const { assertAtRestKeyring } = await import("@/lib/crypto/symmetric");
    assertAtRestKeyring();
    const { assertKeyOpensDatabase } = await import("@/db/canary");
    await assertKeyOpensDatabase();
  }
}
