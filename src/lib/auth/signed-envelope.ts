import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";

// Isomorphic (client + server) canonical form for a signed mutation (envelope v3). Both sides must
// build the EXACT same string, so the signature binds the gateway it is meant for (its origin), the
// HTTP method, the request path (pathname + query string), a timestamp, a one-time nonce, and the
// SHA-256 of the raw request body. This prevents:
//   - using a request signed on another deployment (a preview, another gateway) on this one;
//   - tampering with the body (any changed byte changes `bodySha256`);
//   - replaying a captured request (nonce is single-use, enforced by the unique `signed_action.nonce`);
//   - reusing a signature on a different endpoint or query string (method + path bound);
//   - replaying outside a short window (timestamp checked for freshness).
//
// The signature, audience, timestamp and nonce travel in request headers; the body is sent untouched.
// v2 had no audience: nothing signed with it is accepted any more, neither requests nor stored evidence.
// Field order is fixed by the object literal below; never reorder it.

export const SIGNED_ENVELOPE_VERSION = 3;

/**
 * Domain separation tag, first field of the signed message. Keys are derived exactly like in
 * Antigone, so the same mnemonic may be used in both apps; the tag stops a signature made for
 * one app from verifying in the other.
 */
export const SIGNED_ENVELOPE_DOMAIN = "antigone-pay";

/** Max age (ms) a signed request may have before it is rejected as stale. */
export const SIGNED_REQUEST_TTL_MS = 120_000;

/** Tolerance (ms) for the client clock running AHEAD of the server. */
export const SIGNED_REQUEST_CLOCK_SKEW_MS = 5_000;

// Request headers carrying the signature metadata: `x-request-signature`, `x-request-timestamp`,
// `x-request-nonce`, `x-request-audience`. (`x-gateway-signature` is reserved for outbound webhooks.)
export const SIGNATURE_HEADER = "x-request-signature";
export const TIMESTAMP_HEADER = "x-request-timestamp";
export const NONCE_HEADER = "x-request-nonce";
/**
 * The origin the request was signed for. Only a claim that makes a mismatch readable: the server
 * always verifies the signature against its OWN audience (`currentAudience`).
 */
export const AUDIENCE_HEADER = "x-request-audience";

/** Accepted nonce format (the client sends `crypto.randomUUID()`); anything else is rejected. */
export const NONCE_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

/**
 * Message signed for the login challenge. Domain-tagged like the request envelope, so a challenge
 * signature made for one app (same mnemonic in Antigone) cannot log in to the other, and bound to
 * the gateway's origin (`audience`, see `audience.ts`), so another site cannot relay this gateway's
 * challenge and use the answer. The audience comes first: the nonce is the server's word.
 */
export function loginChallengeMessage(audience: string, nonce: string, pubkey: string): string {
  return `${SIGNED_ENVELOPE_DOMAIN}:login ${audience} ${nonce} ${pubkey}`;
}

/** Hex SHA-256 of the raw request body bytes (empty body hashes the empty string). */
export function bodySha256Hex(body: Uint8Array): string {
  return bytesToHex(sha256(body));
}

export function canonicalSignedMessage(params: {
  /** Origin of the gateway the request is for (`https://pay.example.com`), see `audience.ts`. */
  audience: string;
  method: string;
  /** Pathname + search, exactly as sent (e.g. `/api/payments?x=1`). */
  path: string;
  ts: number;
  nonce: string;
  bodySha256: string;
}): string {
  return JSON.stringify({
    domain: SIGNED_ENVELOPE_DOMAIN,
    v: SIGNED_ENVELOPE_VERSION,
    audience: params.audience,
    method: params.method,
    path: params.path,
    ts: params.ts,
    nonce: params.nonce,
    bodySha256: params.bodySha256,
  });
}
