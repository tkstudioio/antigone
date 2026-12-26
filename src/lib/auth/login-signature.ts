import { schnorr } from "@noble/curves/secp256k1.js";
import { hex } from "@scure/base";
import { currentAudience } from "@/lib/auth/audience";
import { loginChallengeMessage } from "@/lib/auth/signed-envelope";
import { toXOnly } from "@/lib/utils";

/**
 * True when `signature` is a valid Schnorr signature of the login message for THIS gateway's origin
 * (`APP_URL`, never the request's host). Throws when the server does not know its own origin.
 */
export function verifyLoginSignature(nonce: string, pubkey: string, signature: string): boolean {
  const audience = currentAudience();
  try {
    return schnorr.verify(
      hex.decode(signature),
      new TextEncoder().encode(loginChallengeMessage(audience, nonce, pubkey)),
      toXOnly(hex.decode(pubkey))
    );
  } catch {
    return false;
  }
}
