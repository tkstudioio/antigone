import { schnorr } from "@noble/curves/secp256k1.js";
import { hex } from "@scure/base";
import { NextRequest } from "next/server";
import { currentAudience } from "@/lib/auth/audience";
import { signMessage } from "@/lib/auth/signature";
import {
  AUDIENCE_HEADER,
  bodySha256Hex,
  canonicalSignedMessage,
  NONCE_HEADER,
  SIGNATURE_HEADER,
  TIMESTAMP_HEADER,
} from "@/lib/auth/signed-envelope";

/** A fresh random test identity: private key hex and compressed pubkey hex. */
export function testKey() {
  const privateKey = hex.encode(schnorr.utils.randomSecretKey());
  // Compressed form with an even-Y prefix; the server only uses the x-only part.
  const pubkey = `02${hex.encode(schnorr.getPublicKey(hex.decode(privateKey)))}`;
  return { privateKey, pubkey };
}

/** Build a NextRequest signed with the real client envelope code (same as `postSigned`). */
export function signedRequest(params: {
  privateKey: string;
  path: string;
  body: unknown;
  method?: string;
  ts?: number;
  nonce?: string;
  /** The origin the request is signed for (default: the gateway's own). */
  audience?: string;
  /** What the audience header claims, when it differs from the signed one (tamper test). */
  claimedAudience?: string;
  /** Replace the body after signing (tamper test). */
  sendBody?: unknown;
}): NextRequest {
  const method = params.method ?? "POST";
  const ts = params.ts ?? Date.now();
  const nonce = params.nonce ?? crypto.randomUUID();
  const audience = params.audience ?? currentAudience();
  const signedBytes = new TextEncoder().encode(JSON.stringify(params.body));
  const signature = signMessage(
    canonicalSignedMessage({
      audience,
      method,
      path: params.path,
      ts,
      nonce,
      bodySha256: bodySha256Hex(signedBytes),
    }),
    params.privateKey
  );
  return new NextRequest(`http://localhost${params.path}`, {
    method,
    headers: {
      "content-type": "application/json",
      [SIGNATURE_HEADER]: signature,
      [TIMESTAMP_HEADER]: String(ts),
      [NONCE_HEADER]: nonce,
      [AUDIENCE_HEADER]: params.claimedAudience ?? audience,
    },
    body: JSON.stringify(params.sendBody ?? params.body),
  });
}
