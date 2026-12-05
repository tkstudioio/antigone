import { schnorr } from "@noble/curves/secp256k1.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { describe, expect, it } from "vitest";
import { signMessage } from "@/lib/auth/signature";
import { bodySha256Hex, canonicalSignedMessage } from "@/lib/auth/signed-envelope";
import {
  samePubkey,
  signedActionHash,
  verifySignedAction,
  type SignedActionRecord,
} from "@/lib/auth/verify-signed-action";

const newKey = () => schnorr.utils.randomSecretKey();
const compressedPubkey = (priv: Uint8Array) => `02${bytesToHex(schnorr.getPublicKey(priv))}`;

const privBytes = newKey();
const priv = bytesToHex(privBytes);
const pubkey = compressedPubkey(privBytes);
const otherPubkey = compressedPubkey(newKey());

const body = JSON.stringify({ amount: 1000 });
const base = { method: "POST", path: "/api/payments", ts: 1700000000000, nonce: "n-1" };
const sha = (text: string) => bodySha256Hex(new TextEncoder().encode(text));
const record: SignedActionRecord = {
  id: 1,
  pubkey,
  ...base,
  bodySha256: sha(body),
  body,
  signature: signMessage(canonicalSignedMessage({ ...base, bodySha256: sha(body) }), priv),
};
const expected = { pubkey, path: "/api/payments" };

describe("verifySignedAction", () => {
  it("accepts a valid record", () => {
    expect(verifySignedAction(record, expected)).toMatchObject({
      ok: true,
      body: { amount: 1000 },
    });
  });

  it("fails with bad-signature when body and hash are consistently altered", () => {
    const body2 = JSON.stringify({ amount: 9999 });
    const tampered = { ...record, body: body2, bodySha256: sha(body2) };
    expect(verifySignedAction(tampered, expected)).toMatchObject({
      ok: false,
      reason: "bad-signature",
    });
  });

  it("fails with body-hash-mismatch when only the body changes", () => {
    const tampered = { ...record, body: body.replace("1000", "1001") };
    expect(verifySignedAction(tampered, expected)).toMatchObject({
      ok: false,
      reason: "body-hash-mismatch",
    });
  });

  it("fails with wrong-author for another pubkey", () => {
    expect(verifySignedAction(record, { ...expected, pubkey: otherPubkey })).toMatchObject({
      ok: false,
      reason: "wrong-author",
    });
  });

  it("samePubkey and signedActionHash", () => {
    expect(samePubkey(pubkey, pubkey.toUpperCase())).toBe(true);
    expect(signedActionHash(record)).toMatch(/^[0-9a-f]{64}$/);
  });
});
