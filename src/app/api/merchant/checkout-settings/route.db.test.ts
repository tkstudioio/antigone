import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PRICING_UNAVAILABLE } from "@/validators/payments";
import { signedRequest, testKey } from "@/test/sign-request";

let session: { user: { pubkey: string; isAdmin: boolean } } | null = null;
vi.mock("next-auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next-auth")>()),
  getServerSession: vi.fn(async () => session),
}));
const fiat = vi.hoisted(() => ({ on: true }));
vi.mock("@/lib/fiat-pricing", () => ({
  get FIAT_PRICING_ENABLED() {
    return fiat.on;
  },
}));

type Db = typeof import("@/db").db;
let db: Db;
let route: typeof import("@/app/api/merchant/checkout-settings/route");

const PATH = "/api/merchant/checkout-settings";
const BODY = { defaultLinkTtlMinutes: null, defaultSuccessUrl: null, defaultCancelUrl: null };

beforeAll(async () => {
  process.env.AT_REST_KEY = Buffer.alloc(32, 7).toString("base64");
  ({ db } = await import("@/db"));
  route = await import("@/app/api/merchant/checkout-settings/route");
});

let key: ReturnType<typeof testKey>;
beforeEach(async () => {
  fiat.on = true;
  key = testKey();
  await db.account.create({ data: { pubkey: key.pubkey, username: "merchant" } });
  const action = await db.signedAction.create({
    data: {
      pubkey: key.pubkey,
      method: "PUT",
      path: "/api/merchant/settings",
      ts: BigInt(Date.now()),
      nonce: crypto.randomUUID(),
      bodySha256: "00",
      body: "{}",
      signature: "00",
    },
  });
  await db.merchant.create({
    data: {
      pubkey: key.pubkey,
      displayName: "Shop",
      payoutAddress: "tark1payout",
      settingsActionId: action.id,
    },
  });
  session = { user: { pubkey: key.pubkey, isAdmin: false } };
});

const put = (body: object) =>
  route.PUT(signedRequest({ privateKey: key.privateKey, path: PATH, method: "PUT", body }), {
    params: Promise.resolve({}),
  });
const currency = async () =>
  (await db.merchant.findUniqueOrThrow({ where: { pubkey: key.pubkey } })).defaultCurrency;

describe("PUT /api/merchant/checkout-settings: the currency", () => {
  it("saves it, answers it, and a body without it keeps it", async () => {
    const saved = await put({ ...BODY, defaultCurrency: "EUR" });
    expect(saved.status).toBe(200);
    expect((await saved.json()).merchant.defaultCurrency).toBe("EUR");

    const older = await put({ ...BODY, defaultLinkTtlMinutes: 1440 });
    expect(older.status).toBe(200);
    expect((await older.json()).merchant).toMatchObject({
      defaultCurrency: "EUR",
      defaultLinkTtlMinutes: 1440,
    });
    expect(await currency()).toBe("EUR");

    expect((await put({ ...BODY, defaultCurrency: null })).status).toBe(200);
    expect(await currency()).toBeNull();
  });

  it("flag off: 422 to a currency, nothing saved", async () => {
    fiat.on = false;
    const res = await put({ ...BODY, defaultLinkTtlMinutes: 1440, defaultCurrency: "USD" });
    expect(res.status).toBe(422);
    expect((await res.json()).error).toBe(PRICING_UNAVAILABLE);
    const row = await db.merchant.findUniqueOrThrow({ where: { pubkey: key.pubkey } });
    expect(row.defaultCurrency).toBeNull();
    expect(row.defaultLinkTtlMinutes).toBeNull();
  });

  it("flag off: null or no currency is accepted, and a stored one survives its absence", async () => {
    await db.merchant.update({ where: { pubkey: key.pubkey }, data: { defaultCurrency: "EUR" } });
    fiat.on = false;
    expect((await put(BODY)).status).toBe(200);
    expect(await currency()).toBe("EUR");
    expect((await put({ ...BODY, defaultCurrency: null })).status).toBe(200);
    expect(await currency()).toBeNull();
  });

  it("leaves the payments already made as they are", async () => {
    const row = await db.payment.create({
      data: {
        id: `pay_${crypto.randomUUID().replaceAll("-", "")}`,
        merchantPubkey: key.pubkey,
        nonce: "00",
        amount: 1000,
        fee: 330,
        feeBps: 100,
        description: "Coffee",
        expiresAt: new Date(Date.now() + 60_000),
        artifact: "{}",
        disputedArtifact: "{}",
      },
    });
    const read = () =>
      db.payment.findUniqueOrThrow({
        where: { id: row.id },
        select: { amount: true, fee: true, currency: true, priceValue: true, updatedAt: true },
      });
    const before = await read();
    expect((await put({ ...BODY, defaultCurrency: "EUR" })).status).toBe(200);
    expect(await read()).toEqual(before);
  });
});
