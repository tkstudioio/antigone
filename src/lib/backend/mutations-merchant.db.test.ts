import { ArkAddress } from "@arkade-os/sdk";
import { beforeAll, describe, expect, it } from "vitest";
import { testKey } from "@/test/sign-request";

type Db = typeof import("@/db").db;
let db: Db;
let mutations: typeof import("@/lib/backend/mutations-merchant");
let queries: typeof import("@/lib/backend/query-merchant");

const address = (fill: number) =>
  new ArkAddress(new Uint8Array(32).fill(2), new Uint8Array(32).fill(fill), "tark").encode();

beforeAll(async () => {
  process.env.AT_REST_KEY = Buffer.alloc(32, 7).toString("base64");
  ({ db } = await import("@/db"));
  mutations = await import("@/lib/backend/mutations-merchant");
  queries = await import("@/lib/backend/query-merchant");
});

/** A merchant account plus a fresh SignedAction row standing in for one PUT. */
async function setup() {
  const { pubkey } = testKey();
  await db.account.create({ data: { pubkey, username: "merchant" } });
  const newAction = async () =>
    (
      await db.signedAction.create({
        data: {
          pubkey,
          method: "PUT",
          path: "/api/merchant/settings",
          ts: BigInt(Date.now()),
          nonce: crypto.randomUUID(),
          bodySha256: "00",
          body: "{}",
          signature: "00",
        },
      })
    ).id;
  return { pubkey, newAction };
}

describe("saveMerchantSettings", () => {
  it("creates the merchant on the first save and points at the new action", async () => {
    const { pubkey, newAction } = await setup();
    const id = await newAction();
    await mutations.saveMerchantSettings(
      pubkey,
      { displayName: "Shop", payoutAddress: address(3), webhookUrl: null },
      id
    );
    const row = await db.merchant.findUniqueOrThrow({ where: { pubkey } });
    expect(row.settingsActionId).toBe(id);
    expect(row.payoutAddress).toBe(address(3));
    expect(row.webhookSecretEnc).toBeNull();
  });

  it("a second save replaces the settings action", async () => {
    const { pubkey, newAction } = await setup();
    const base = { displayName: "Shop", payoutAddress: address(3), webhookUrl: null };
    await mutations.saveMerchantSettings(pubkey, base, await newAction());
    const second = await newAction();
    await mutations.saveMerchantSettings(pubkey, { ...base, payoutAddress: address(4) }, second);
    const row = await db.merchant.findUniqueOrThrow({ where: { pubkey } });
    expect(row.settingsActionId).toBe(second);
    expect(row.payoutAddress).toBe(address(4));
  });

  it("creates the webhook secret once, keeps it when the url is cleared", async () => {
    const { pubkey, newAction } = await setup();
    const base = { displayName: "Shop", payoutAddress: address(3) };
    await mutations.saveMerchantSettings(
      pubkey,
      { ...base, webhookUrl: "https://shop.example/hook" },
      await newAction()
    );
    const first = (await db.merchant.findUniqueOrThrow({ where: { pubkey } })).webhookSecretEnc;
    expect(first).toBeTruthy();
    const secret = await queries.getWebhookSecret(pubkey);
    expect(secret).toMatch(/^whsec_[A-Za-z0-9_-]{43}$/);
    expect(first).not.toContain(secret!);

    await mutations.saveMerchantSettings(
      pubkey,
      { ...base, webhookUrl: "https://shop.example/other" },
      await newAction()
    );
    expect((await db.merchant.findUniqueOrThrow({ where: { pubkey } })).webhookSecretEnc).toBe(
      first
    );
    await mutations.saveMerchantSettings(pubkey, { ...base, webhookUrl: null }, await newAction());
    expect((await db.merchant.findUniqueOrThrow({ where: { pubkey } })).webhookSecretEnc).toBe(
      first
    );
  });
});

describe("rotateWebhookSecret", () => {
  it("changes webhookSecretEnc", async () => {
    const { pubkey, newAction } = await setup();
    await mutations.saveMerchantSettings(
      pubkey,
      { displayName: "Shop", payoutAddress: address(3), webhookUrl: "https://shop.example/hook" },
      await newAction()
    );
    const before = await queries.getWebhookSecret(pubkey);
    expect(await mutations.rotateWebhookSecret(pubkey)).toBe(true);
    const after = await queries.getWebhookSecret(pubkey);
    expect(after).not.toBe(before);
    expect(after).toMatch(/^whsec_/);
  });

  it("refuses when no webhook url is configured", async () => {
    const { pubkey, newAction } = await setup();
    await mutations.saveMerchantSettings(
      pubkey,
      { displayName: "Shop", payoutAddress: address(3), webhookUrl: null },
      await newAction()
    );
    expect(await mutations.rotateWebhookSecret(pubkey)).toBe(false);
  });
});

describe("getMerchantSettings", () => {
  it("returns null for a merchant with no row and the signed record otherwise", async () => {
    const { pubkey, newAction } = await setup();
    expect(await queries.getMerchantSettings(pubkey)).toEqual({ merchant: null, action: null });
    const id = await newAction();
    await mutations.saveMerchantSettings(
      pubkey,
      { displayName: "Shop", payoutAddress: address(3), webhookUrl: null },
      id
    );
    const res = await queries.getMerchantSettings(pubkey);
    expect(res.merchant?.payoutAddress).toBe(address(3));
    expect(res.action?.id).toBe(id);
    expect(res.merchant).not.toHaveProperty("webhookSecretEnc");
  });
});
