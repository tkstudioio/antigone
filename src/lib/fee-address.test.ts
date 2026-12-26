import { ArkAddress } from "@arkade-os/sdk";
import { describe, expect, it } from "vitest";
import { addressToScript } from "@/lib/ark/address";
import { currentAudience } from "@/lib/auth/audience";
import { signMessage } from "@/lib/auth/signature";
import { bodySha256Hex, canonicalSignedMessage } from "@/lib/auth/signed-envelope";
import type { SignedActionRecord } from "@/lib/auth/verify-signed-action";
import { FEE_SETTINGS_PATH, feeFormPrefill, verifyFeeAddress } from "@/lib/fee-address";
import { testKey } from "@/test/sign-request";

const address = new ArkAddress(
  new Uint8Array(32).fill(2),
  new Uint8Array(32).fill(3),
  "tark"
).encode();

const arbiter = testKey();
const stranger = testKey();

function sign(
  key: ReturnType<typeof testKey>,
  body: unknown,
  overrides: { method?: string; path?: string } = {}
): SignedActionRecord {
  const text = JSON.stringify(body);
  const bodySha256 = bodySha256Hex(new TextEncoder().encode(text));
  const envelope = {
    audience: currentAudience(),
    method: overrides.method ?? "PUT",
    path: overrides.path ?? FEE_SETTINGS_PATH,
    ts: 1_700_000_000_000,
    nonce: crypto.randomUUID(),
  };
  return {
    id: 1,
    pubkey: key.pubkey,
    ...envelope,
    bodySha256,
    body: text,
    signature: signMessage(canonicalSignedMessage({ ...envelope, bodySha256 }), key.privateKey),
  };
}

describe("verifyFeeAddress", () => {
  it("accepts an action signed by the arbiter and returns the fee script", () => {
    const result = verifyFeeAddress(
      sign(arbiter, { feeBps: 100, feeAddress: address }),
      arbiter.pubkey
    );
    expect(result).toEqual({
      ok: true,
      feeAddress: address,
      feeScript: addressToScript(address),
    });
    expect(addressToScript(address)).toMatch(/^5120[0-9a-f]{64}$/);
  });

  it("rejects an action signed by any other key", () => {
    const result = verifyFeeAddress(
      sign(stranger, { feeBps: 100, feeAddress: address }),
      arbiter.pubkey
    );
    expect(result.ok).toBe(false);
  });

  it("rejects a body address that is not an Arkade address", () => {
    const onchain = "tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx";
    expect(
      verifyFeeAddress(sign(arbiter, { feeBps: 100, feeAddress: onchain }), arbiter.pubkey).ok
    ).toBe(false);
  });

  it("rejects an address of another network", () => {
    const mainnet = new ArkAddress(
      new Uint8Array(32).fill(2),
      new Uint8Array(32).fill(3),
      "ark"
    ).encode();
    expect(
      verifyFeeAddress(sign(arbiter, { feeBps: 100, feeAddress: mainnet }), arbiter.pubkey).ok
    ).toBe(false);
  });

  it("rejects a signature made for another endpoint or method", () => {
    const body = { feeBps: 100, feeAddress: address };
    expect(
      verifyFeeAddress(sign(arbiter, body, { path: "/api/merchant/settings" }), arbiter.pubkey).ok
    ).toBe(false);
    expect(verifyFeeAddress(sign(arbiter, body, { method: "POST" }), arbiter.pubkey).ok).toBe(
      false
    );
  });

  it("rejects a missing action and an out-of-range fee", () => {
    expect(verifyFeeAddress(null, arbiter.pubkey).ok).toBe(false);
    expect(
      verifyFeeAddress(sign(arbiter, { feeBps: 1001, feeAddress: address }), arbiter.pubkey).ok
    ).toBe(false);
  });

  it("rejects a body altered after signing", () => {
    const record = sign(arbiter, { feeBps: 100, feeAddress: address });
    const tampered = { ...record, body: JSON.stringify({ feeBps: 0, feeAddress: address }) };
    expect(verifyFeeAddress(tampered, arbiter.pubkey).ok).toBe(false);
  });
});

describe("feeFormPrefill", () => {
  const keys = { browserPubkey: arbiter.pubkey, sessionPubkey: arbiter.pubkey };
  const stored = { feeBps: 100, feeAddress: address };

  it("prefills from the signed body when everything matches", () => {
    const record = sign(arbiter, stored);
    expect(feeFormPrefill(stored, record, keys)).toEqual({ status: "ok", prefill: stored });
  });

  it("flags a stored value that differs from the signed one and prefills the signed one", () => {
    const record = sign(arbiter, stored);
    const view = feeFormPrefill({ ...stored, feeBps: 900 }, record, keys);
    expect(view.status).toBe("mismatch");
    expect(view.prefill).toEqual(stored);
  });

  it("prefills nothing for a forged record", () => {
    const view = feeFormPrefill(stored, sign(stranger, stored), keys);
    expect(view.status).toBe("unverified");
    expect(view.prefill).toBeNull();
  });
});
