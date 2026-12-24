import { ArkAddress } from "@arkade-os/sdk";
import { beforeAll, describe, expect, it } from "vitest";
import { testKey } from "@/test/sign-request";

type Db = typeof import("@/db").db;
let db: Db;
let mutations: typeof import("@/lib/backend/mutations-merchant");
let queries: typeof import("@/lib/backend/query-merchant");

const address = (fill: number) =>
  new ArkAddress(new Uint8Array(32).fill(2), new Uint8Array(32).fill(fill), "tark").encode();

const SETTINGS = { displayName: "Shop", payoutAddress: address(3) };
const HOOK = "https://shop.example/hook";

beforeAll(async () => {
  process.env.AT_REST_KEY = Buffer.alloc(32, 7).toString("base64");
  ({ db } = await import("@/db"));
  mutations = await import("@/lib/backend/mutations-merchant");
  queries = await import("@/lib/backend/query-merchant");
});

/** A merchant account plus a factory of SignedAction rows standing in for signed PUTs. */
async function setup() {
  const { pubkey } = testKey();
  await db.account.create({ data: { pubkey, username: "merchant" } });
  const newAction = async (path = "/api/merchant/settings") =>
    (
      await db.signedAction.create({
        data: {
          pubkey,
          method: "PUT",
          path,
          ts: BigInt(Date.now()),
          nonce: crypto.randomUUID(),
          bodySha256: "00",
          body: "{}",
          signature: "00",
        },
      })
    ).id;
  const newHookAction = () => newAction("/api/merchant/webhook");
  return { pubkey, newAction, newHookAction };
}

describe("saveMerchantSettings", () => {
  it("creates the merchant on the first save and points at the new action", async () => {
    const { pubkey, newAction } = await setup();
    const id = await newAction();
    await mutations.saveMerchantSettings(pubkey, SETTINGS, id);
    const row = await db.merchant.findUniqueOrThrow({ where: { pubkey } });
    expect(row.settingsActionId).toBe(id);
    expect(row.payoutAddress).toBe(address(3));
    expect(row.webhookUrl).toBeNull();
    expect(row.webhookActionId).toBeNull();
    expect(row.webhookSecretEnc).toBeNull();
  });

  it("a second save replaces the settings action and leaves the webhook alone", async () => {
    const { pubkey, newAction, newHookAction } = await setup();
    await mutations.saveMerchantSettings(pubkey, SETTINGS, await newAction());
    const hookId = await newHookAction();
    await mutations.saveMerchantWebhook(pubkey, { webhookUrl: HOOK }, hookId);
    const second = await newAction();
    await mutations.saveMerchantSettings(
      pubkey,
      { ...SETTINGS, payoutAddress: address(4) },
      second
    );
    const row = await db.merchant.findUniqueOrThrow({ where: { pubkey } });
    expect(row.settingsActionId).toBe(second);
    expect(row.payoutAddress).toBe(address(4));
    expect(row.webhookUrl).toBe(HOOK);
    expect(row.webhookActionId).toBe(hookId);
  });
});

describe("saveMerchantWebhook", () => {
  it("refuses when the merchant has no settings yet", async () => {
    const { pubkey, newHookAction } = await setup();
    expect(
      await mutations.saveMerchantWebhook(pubkey, { webhookUrl: HOOK }, await newHookAction())
    ).toBe(false);
    expect(await db.merchant.findUnique({ where: { pubkey } })).toBeNull();
  });

  it("stores the url with its own evidence and creates the secret once, kept on clear", async () => {
    const { pubkey, newAction, newHookAction } = await setup();
    await mutations.saveMerchantSettings(pubkey, SETTINGS, await newAction());

    const id = await newHookAction();
    expect(await mutations.saveMerchantWebhook(pubkey, { webhookUrl: HOOK }, id)).toBe(true);
    const row = await db.merchant.findUniqueOrThrow({ where: { pubkey } });
    expect(row.webhookUrl).toBe(HOOK);
    expect(row.webhookActionId).toBe(id);
    const first = row.webhookSecretEnc;
    expect(first).toBeTruthy();
    const secret = await queries.getWebhookSecret(pubkey);
    expect(secret).toMatch(/^whsec_[A-Za-z0-9_-]{43}$/);
    expect(first).not.toContain(secret!);

    await mutations.saveMerchantWebhook(
      pubkey,
      { webhookUrl: "https://shop.example/other" },
      await newHookAction()
    );
    expect((await db.merchant.findUniqueOrThrow({ where: { pubkey } })).webhookSecretEnc).toBe(
      first
    );
    const cleared = await newHookAction();
    await mutations.saveMerchantWebhook(pubkey, { webhookUrl: null }, cleared);
    const after = await db.merchant.findUniqueOrThrow({ where: { pubkey } });
    expect(after.webhookUrl).toBeNull();
    expect(after.webhookActionId).toBe(cleared);
    expect(after.webhookSecretEnc).toBe(first);
  });
});

describe("saveCheckoutSettings", () => {
  const PATH = "/api/merchant/checkout-settings";
  const NONE = { defaultLinkTtlMinutes: null, defaultSuccessUrl: null, defaultCancelUrl: null };
  const DEFAULTS = {
    defaultLinkTtlMinutes: 1440,
    defaultSuccessUrl: "https://shop.example/thanks",
    defaultCancelUrl: "https://shop.example/cart",
  };

  it("refuses when the merchant has no settings yet", async () => {
    const { pubkey, newAction } = await setup();
    expect(await mutations.saveCheckoutSettings(pubkey, DEFAULTS, await newAction(PATH))).toBe(
      false
    );
  });

  it("stores the defaults of new payments with their evidence; null clears them", async () => {
    const { pubkey, newAction } = await setup();
    await mutations.saveMerchantSettings(pubkey, SETTINGS, await newAction());
    const id = await newAction(PATH);
    expect(await mutations.saveCheckoutSettings(pubkey, DEFAULTS, id)).toBe(true);
    let row = await db.merchant.findUniqueOrThrow({ where: { pubkey } });
    expect(row).toMatchObject(DEFAULTS);
    expect(row.defaultLinkTtlActionId).toBe(id);
    const { merchant } = await queries.getMerchantSettings(pubkey);
    expect(merchant).toMatchObject(DEFAULTS);

    await mutations.saveCheckoutSettings(pubkey, NONE, await newAction(PATH));
    row = await db.merchant.findUniqueOrThrow({ where: { pubkey } });
    expect(row).toMatchObject(NONE);
  });
});

describe("rotateWebhookSecret", () => {
  it("changes webhookSecretEnc", async () => {
    const { pubkey, newAction, newHookAction } = await setup();
    await mutations.saveMerchantSettings(pubkey, SETTINGS, await newAction());
    await mutations.saveMerchantWebhook(pubkey, { webhookUrl: HOOK }, await newHookAction());
    const before = await queries.getWebhookSecret(pubkey);
    expect(await mutations.rotateWebhookSecret(pubkey)).toBe(true);
    const after = await queries.getWebhookSecret(pubkey);
    expect(after).not.toBe(before);
    expect(after).toMatch(/^whsec_/);
  });

  it("refuses when no webhook url is configured", async () => {
    const { pubkey, newAction } = await setup();
    await mutations.saveMerchantSettings(pubkey, SETTINGS, await newAction());
    expect(await mutations.rotateWebhookSecret(pubkey)).toBe(false);
  });
});

describe("getMerchantSettings", () => {
  it("returns null for a merchant with no row and both signed records otherwise", async () => {
    const { pubkey, newAction, newHookAction } = await setup();
    expect(await queries.getMerchantSettings(pubkey)).toEqual({
      merchant: null,
      settingsAction: null,
      webhookAction: null,
      gatewayDefaultLinkTtlMinutes: 30,
    });
    const id = await newAction();
    await mutations.saveMerchantSettings(pubkey, SETTINGS, id);
    let res = await queries.getMerchantSettings(pubkey);
    expect(res.merchant?.payoutAddress).toBe(address(3));
    expect(res.settingsAction?.id).toBe(id);
    expect(res.webhookAction).toBeNull();
    expect(res.merchant).not.toHaveProperty("webhookSecretEnc");

    const hookId = await newHookAction();
    await mutations.saveMerchantWebhook(pubkey, { webhookUrl: HOOK }, hookId);
    res = await queries.getMerchantSettings(pubkey);
    expect(res.merchant?.webhookUrl).toBe(HOOK);
    expect(res.webhookAction?.id).toBe(hookId);
    expect(res.webhookAction?.path).toBe("/api/merchant/webhook");
  });
});
