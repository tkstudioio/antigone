import { schnorr } from "@noble/curves/secp256k1.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { afterEach, describe, expect, it, vi } from "vitest";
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
const AUDIENCE = "https://pay.example";
const base = {
  audience: AUDIENCE,
  method: "POST",
  path: "/api/payments",
  ts: 1700000000000,
  nonce: "n-1",
};
const sha = (text: string) => bodySha256Hex(new TextEncoder().encode(text));
const record: SignedActionRecord = {
  id: 1,
  pubkey,
  ...base,
  bodySha256: sha(body),
  body,
  signature: signMessage(canonicalSignedMessage({ ...base, bodySha256: sha(body) }), priv),
};
const expected = { pubkey, audience: AUDIENCE, path: "/api/payments" };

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

  it("fails with wrong-audience for a record signed for another gateway", () => {
    expect(
      verifySignedAction(record, { ...expected, audience: "https://preview.example" })
    ).toMatchObject({ ok: false, reason: "wrong-audience" });
  });

  it("fails when the server relabels a record signed for another gateway", () => {
    const relabelled = { ...record, audience: "https://preview.example" };
    expect(
      verifySignedAction(relabelled, { ...expected, audience: "https://preview.example" })
    ).toMatchObject({ ok: false, reason: "bad-signature" });
  });

  it("refuses a record from before the audience existed", () => {
    const old = { ...record, audience: "" };
    expect(verifySignedAction(old, expected)).toMatchObject({
      ok: false,
      reason: "wrong-audience",
    });
    expect(verifySignedAction(old, { ...expected, audience: "" }).ok).toBe(false);
  });

  describe("default audience", () => {
    const byDefault = { pubkey, path: "/api/payments" };
    afterEach(() => {
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    });

    it("is the origin of APP_URL on the server", () => {
      vi.stubEnv("APP_URL", "https://PAY.example/");
      expect(verifySignedAction(record, byDefault).ok).toBe(true);
      vi.stubEnv("APP_URL", "https://other.example");
      expect(verifySignedAction(record, byDefault).ok).toBe(false);
    });

    it("is the page's own origin in a browser, whatever APP_URL says", () => {
      vi.stubEnv("APP_URL", AUDIENCE);
      vi.stubGlobal("window", { location: { origin: "https://preview.example" } });
      expect(verifySignedAction(record, byDefault).ok).toBe(false);
      vi.stubGlobal("window", { location: { origin: AUDIENCE } });
      expect(verifySignedAction(record, byDefault).ok).toBe(true);
    });

    it("accepts evidence of a previous origin, but not when the caller names one gateway", () => {
      vi.stubEnv("APP_URL", "https://new.example");
      expect(verifySignedAction(record, byDefault).ok).toBe(false);
      vi.stubEnv("NEXT_PUBLIC_PREVIOUS_ORIGINS", `https://older.example,${AUDIENCE}`);
      expect(verifySignedAction(record, byDefault).ok).toBe(true);
      expect(
        verifySignedAction(record, { ...byDefault, audience: "https://new.example" })
      ).toMatchObject({ reason: "wrong-audience" });
      // The label is still part of the signature.
      expect(
        verifySignedAction({ ...record, audience: "https://older.example" }, byDefault)
      ).toMatchObject({ reason: "bad-signature" });
    });

    it("verifies nothing, without throwing, when a production server does not know its own", () => {
      vi.stubEnv("APP_URL", "");
      vi.stubEnv("NODE_ENV", "production");
      expect(verifySignedAction(record, byDefault)).toMatchObject({ reason: "wrong-audience" });
    });
  });

  it("samePubkey and signedActionHash", () => {
    expect(samePubkey(pubkey, pubkey.toUpperCase())).toBe(true);
    expect(signedActionHash(record)).toMatch(/^[0-9a-f]{64}$/);
    expect(signedActionHash({ ...record, audience: "https://preview.example" })).not.toBe(
      signedActionHash(record)
    );
  });
});
