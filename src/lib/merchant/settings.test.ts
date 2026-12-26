import { ArkAddress } from "@arkade-os/sdk";
import { schnorr } from "@noble/curves/secp256k1.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { describe, expect, it } from "vitest";
import { currentAudience } from "@/lib/auth/audience";
import { signMessage } from "@/lib/auth/signature";
import { bodySha256Hex, canonicalSignedMessage } from "@/lib/auth/signed-envelope";
import type { SignedActionRecord } from "@/lib/auth/verify-signed-action";
import {
  MERCHANT_SETTINGS_PATH,
  MERCHANT_WEBHOOK_PATH,
  settingsFormPrefill,
  verifyMerchantSettings,
  verifyMerchantWebhook,
  webhookFormPrefill,
  type MerchantSettings,
} from "@/lib/merchant/settings";
import { merchantSettingsSchema, merchantWebhookSchema } from "@/validators";

const address = (fill: number) =>
  new ArkAddress(new Uint8Array(32).fill(2), new Uint8Array(32).fill(fill), "tark").encode();

function keypair() {
  const priv = schnorr.utils.randomSecretKey();
  return { priv: bytesToHex(priv), pubkey: `02${bytesToHex(schnorr.getPublicKey(priv))}` };
}

function record(
  signer: ReturnType<typeof keypair>,
  body: unknown,
  over: Partial<SignedActionRecord> = {},
  path = MERCHANT_SETTINGS_PATH
): SignedActionRecord {
  const text = JSON.stringify(body);
  const bodySha256 = bodySha256Hex(new TextEncoder().encode(text));
  const base = {
    audience: currentAudience(),
    method: "PUT",
    path,
    ts: 1700000000000,
    nonce: "n-1",
  };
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
const settings: MerchantSettings = { displayName: "Shop", payoutAddress: address(3) };
/** The browser holds the merchant key and the session agrees. */
const keys = { browserPubkey: merchant.pubkey, sessionPubkey: merchant.pubkey };

describe("merchantSettingsSchema / merchantWebhookSchema", () => {
  it("validates name and address", () => {
    expect(merchantSettingsSchema.safeParse(settings).success).toBe(true);
    expect(merchantSettingsSchema.safeParse({ ...settings, displayName: "" }).success).toBe(false);
    expect(merchantSettingsSchema.safeParse({ ...settings, payoutAddress: "x" }).success).toBe(
      false
    );
  });

  it("validates the webhook url", () => {
    for (const [url, ok] of [
      ["https://shop.example/hook", true],
      ["http://localhost:3000/hook", true],
      ["http://127.0.0.1/hook", true],
      [null, true],
      ["http://shop.example/hook", false],
      ["ftp://shop.example", false],
      ["nonsense", false],
    ] as const) {
      expect(merchantWebhookSchema.safeParse({ webhookUrl: url }).success).toBe(ok);
    }
  });
});

describe("verifyMerchantSettings", () => {
  it("returns the settings of a record signed by the merchant", () => {
    expect(verifyMerchantSettings(record(merchant, settings), merchant.pubkey)).toEqual({
      ok: true,
      body: settings,
    });
  });

  it("fails when signed by another key", () => {
    expect(verifyMerchantSettings(record(keypair(), settings), merchant.pubkey).ok).toBe(false);
  });

  it("fails on a wrong method, wrong path, malformed body or no record", () => {
    const check = (r: SignedActionRecord | null) => verifyMerchantSettings(r, merchant.pubkey).ok;
    expect(check(record(merchant, settings, { method: "POST" }))).toBe(false);
    expect(check(record(merchant, settings, { path: "/api/x" }))).toBe(false);
    expect(check(record(merchant, { displayName: "" }))).toBe(false);
    expect(check(null)).toBe(false);
  });

  it("does not accept a webhook record as settings (or vice versa)", () => {
    const hook = record(merchant, { webhookUrl: null }, {}, MERCHANT_WEBHOOK_PATH);
    expect(verifyMerchantSettings(hook, merchant.pubkey).ok).toBe(false);
    expect(verifyMerchantWebhook(record(merchant, settings), merchant.pubkey).ok).toBe(false);
  });
});

describe("forged records", () => {
  const evil = { ...settings, payoutAddress: address(9) };

  it("rejects a signature made by another key under the merchant pubkey", () => {
    const forged = record(keypair(), settings, { pubkey: merchant.pubkey });
    const res = verifyMerchantSettings(forged, merchant.pubkey);
    expect(res.ok).toBe(false);
    expect(!res.ok && res.reason).toMatch(/signature is not valid/i);
  });

  it("rejects a body edited after signing (hash mismatch)", () => {
    const edited = record(merchant, settings, { body: JSON.stringify(evil) });
    const res = verifyMerchantSettings(edited, merchant.pubkey);
    expect(res.ok).toBe(false);
    expect(!res.ok && res.reason).toMatch(/does not match the signed hash/i);
  });
});

describe("settingsFormPrefill", () => {
  const rec = record(merchant, settings);
  const run = (
    stored: MerchantSettings | null,
    r: SignedActionRecord | null,
    k: { browserPubkey: string | null; sessionPubkey: string } = keys
  ) => settingsFormPrefill(stored, r, k);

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
    expect(res.status === "mismatch" && res.reason).toMatch(/payout address/i);
  });

  it("flags a differing display name", () => {
    expect(run({ ...settings, displayName: "Evil" }, rec).status).toBe("mismatch");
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

  it("prefills nothing when the session reports another pubkey than the browser key", () => {
    // A malicious server: it reports the attacker's pubkey and a record the attacker signed.
    const attacker = keypair();
    const evil = { ...settings, payoutAddress: address(9) };
    const res = run(evil, record(attacker, evil), {
      browserPubkey: merchant.pubkey,
      sessionPubkey: attacker.pubkey,
    });
    expect(res.status).toBe("identity-mismatch");
    expect(res.prefill).toBeNull();
  });

  it("checks against the browser key, never the session pubkey", () => {
    const attacker = keypair();
    const evil = { ...settings, payoutAddress: address(9) };
    // Even with a matching session claim, a record not signed by the browser key never verifies.
    const res = run(evil, record(attacker, evil), {
      browserPubkey: merchant.pubkey,
      sessionPubkey: merchant.pubkey,
    });
    expect(res.status).toBe("unverified");
    expect(res.prefill).toBeNull();
  });

  it("prefills nothing when no key is unlocked on this device", () => {
    const res = run(settings, rec, { browserPubkey: null, sessionPubkey: merchant.pubkey });
    expect(res).toEqual({ status: "locked", prefill: null });
  });
});

describe("webhookFormPrefill", () => {
  const hook = { webhookUrl: "https://shop.example/hook" };
  const rec = record(merchant, hook, {}, MERCHANT_WEBHOOK_PATH);

  it("prefills from the signed webhook action", () => {
    expect(webhookFormPrefill(hook, rec, keys)).toEqual({ status: "ok", prefill: hook });
  });

  it("flags a stored url that differs from the signed one", () => {
    const res = webhookFormPrefill({ webhookUrl: "https://evil.example" }, rec, keys);
    expect(res.status).toBe("mismatch");
    expect(res.prefill).toEqual(hook);
  });

  it("is unverified when a url is stored without a webhook action", () => {
    const res = webhookFormPrefill(hook, null, keys);
    expect(res.status).toBe("unverified");
    expect(res.prefill).toBeNull();
  });

  it("applies the same identity and lock rules", () => {
    const other = keypair().pubkey;
    expect(
      webhookFormPrefill(hook, rec, { browserPubkey: merchant.pubkey, sessionPubkey: other }).status
    ).toBe("identity-mismatch");
    expect(
      webhookFormPrefill(hook, rec, { browserPubkey: null, sessionPubkey: merchant.pubkey }).status
    ).toBe("locked");
  });
});
