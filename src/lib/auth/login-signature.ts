import { schnorr } from "@noble/curves/secp256k1.js";
import { hex } from "@scure/base";
import { loginChallengeMessage } from "@/lib/auth/signed-envelope";
import { toXOnly } from "@/lib/utils";

/** True when `signature` is a valid Schnorr signature of the domain-tagged login message. */
export function verifyLoginSignature(nonce: string, pubkey: string, signature: string): boolean {
  try {
    return schnorr.verify(
      hex.decode(signature),
      new TextEncoder().encode(loginChallengeMessage(nonce, pubkey)),
      toXOnly(hex.decode(pubkey))
    );
  } catch {
    return false;
  }
}
