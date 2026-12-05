import { ArkAddress } from "@arkade-os/sdk";
import { schnorr } from "@noble/curves/secp256k1.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { describe, expect, it } from "vitest";
import { signMessage } from "@/lib/auth/signature";
import { bodySha256Hex, canonicalSignedMessage } from "@/lib/auth/signed-envelope";
import type { SignedActionRecord } from "@/lib/auth/verify-signed-action";
import {
  checkMerchantSettingsIntegrity,
  settingsFormPrefill,
  MERCHANT_SETTINGS_PATH,
  verifyMerchantSettings,
  type MerchantSettings,
} from "@/lib/merchant/settings";
import { merchantSettingsSchema } from "@/validators";

const address = (fill: number) =>
  new ArkAddress(new Uint8Array(32).fill(2), new Uint8Array(32).fill(fill), "tark").encode();

function keypair() {
  const priv = schnorr.utils.randomSecretKey();
  return { priv: bytesToHex(priv), pubkey: `02${bytesToHex(schnorr.getPublicKey(priv))}` };
}

function record(
  signer: ReturnType<typeof keypair>,
  body: unknown,
  over: Partial<SignedActionRecord> = {}
): SignedActionRecord {
  const text = JSON.stringify(body);
  const bodySha256 = bodySha256Hex(new TextEncoder().encode(text));
  const base = { method: "PUT", path: MERCHANT_SETTINGS_PATH, ts: 1700000000000, nonce: "n-1" };
  return {
    id: 1,
    pubkey: signer.pubkey,
    ...base,
    bodySha256,
    body: text,
    signature: signMessage(canonicalSignedMessage({ ...base, bodySha256 }), signer.priv),
    ...over,
  };
}

const merchant = keypair();
const settings = { displayName: "Shop", payoutAddress: address(3), webhookUrl: null };

describe("merchantSettingsSchema", () => {
  it("validates name, address and webhook url", () => {
    expect(merchantSettingsSchema.safeParse(settings).success).toBe(true);
    expect(merchantSettingsSchema.safeParse({ ...settings, displayName: "" }).success).toBe(false);
    expect(merchantSettingsSchema.safeParse({ ...settings, payoutAddress: "x" }).success).toBe(
      false
    );
    for (const [url, ok] of [
      ["https://shop.example/hook", true],
      ["http://localhost:3000/hook", true],
      ["http://127.0.0.1/hook", true],
      ["http://shop.example/hook", false],
      ["ftp://shop.example", false],
      ["nonsense", false],
    ] as const) {
      expect(merchantSettingsSchema.safeParse({ ...settings, webhookUrl: url }).success).toBe(ok);
    }
  });
});

describe("verifyMerchantSettings", () => {
  it("returns the settings of a record signed by the merchant", () => {
    expect(verifyMerchantSettings(record(merchant, settings), merchant.pubkey)).toEqual({
      ok: true,
      settings,
    });
  });

  it("fails when signed by another key", () => {
    const res = verifyMerchantSettings(record(keypair(), settings), merchant.pubkey);
    expect(res.ok).toBe(false);
  });

  it("fails on a wrong method, wrong path, malformed body or no record", () => {
    const check = (r: SignedActionRecord | null) => verifyMerchantSettings(r, merchant.pubkey).ok;
    expect(check(record(merchant, settings, { method: "POST" }))).toBe(false);
    expect(check(record(merchant, settings, { path: "/api/x" }))).toBe(false);
    expect(check(record(merchant, { displayName: "" }))).toBe(false);
    expect(check(null)).toBe(false);
  });
});

describe("checkMerchantSettingsIntegrity", () => {
  const rec = record(merchant, { ...settings, webhookUrl: "https://shop.example/hook" });
  const stored: MerchantSettings = { ...settings, webhookUrl: "https://shop.example/hook" };
  const check = (s: MerchantSettings, r: SignedActionRecord | null) =>
    checkMerchantSettingsIntegrity(s, r, merchant.pubkey);

  it("is ok when the stored columns match the signed body", () => {
    expect(check(stored, rec)).toEqual({ ok: true });
  });

  it("flags a stored payoutAddress that differs from the signed body", () => {
    const res = check({ ...stored, payoutAddress: address(9) }, rec);
    expect(res.ok).toBe(false);
    expect(!res.ok && res.reason).toMatch(/payout address/i);
  });

  it("flags a differing webhookUrl and displayName, and a failed verification", () => {
    expect(check({ ...stored, webhookUrl: null }, rec).ok).toBe(false);
    expect(check({ ...stored, displayName: "Evil" }, rec).ok).toBe(false);
    expect(check(stored, record(keypair(), settings)).ok).toBe(false);
  });
});

describe("forged records", () => {
  const evil = { ...settings, payoutAddress: address(9) };

  // The record claims the merchant as author, but another key produced the signature.
  const forgedSignature = () => record(keypair(), settings, { pubkey: merchant.pubkey });
  // Body edited after signing; hash and signature left untouched.
  const editedBody = () => record(merchant, settings, { body: JSON.stringify(evil) });

  it("rejects a signature made by another key under the merchant pubkey", () => {
    const res = verifyMerchantSettings(forgedSignature(), merchant.pubkey);
    expect(res.ok).toBe(false);
    expect(!res.ok && res.reason).toMatch(/signature is not valid/i);
  });

  it("rejects a body edited after signing (hash mismatch)", () => {
    const res = verifyMerchantSettings(editedBody(), merchant.pubkey);
    expect(res.ok).toBe(false);
    expect(!res.ok && res.reason).toMatch(/does not match the signed hash/i);
  });

  it("integrity check fails when the body was edited and the hash left unchanged", () => {
    expect(checkMerchantSettingsIntegrity(evil, editedBody(), merchant.pubkey).ok).toBe(false);
  });
});

describe("settingsFormPrefill", () => {
  const rec = record(merchant, settings);
  const run = (stored: MerchantSettings | null, r: SignedActionRecord | null) =>
    settingsFormPrefill(stored, r, merchant.pubkey);

  it("has nothing to show for a merchant with no row", () => {
    expect(run(null, null)).toEqual({ status: "none", prefill: null });
  });

  it("prefills from the signed body when everything matches", () => {
    expect(run(settings, rec)).toEqual({ status: "ok", prefill: settings });
  });

  it("prefills from the SIGNED body, not the stored columns, on a mismatch", () => {
    const res = run({ ...settings, payoutAddress: address(9) }, rec);
    expect(res.status).toBe("mismatch");
    expect(res.prefill).toEqual(settings);
  });

  it("prefills nothing and exposes the claimed values when the record is forged or missing", () => {
    const stored = { ...settings, payoutAddress: address(9) };
    for (const r of [record(keypair(), settings, { pubkey: merchant.pubkey }), null]) {
      const res = run(stored, r);
      expect(res.status).toBe("unverified");
      expect(res.prefill).toBeNull();
      expect(res.status === "unverified" && res.claimed).toEqual(stored);
    }
  });
});
