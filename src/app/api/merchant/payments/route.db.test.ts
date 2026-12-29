import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { config } from "@/lib/config";
import { signedRequest, testKey } from "@/test/sign-request";

let session: { user: { pubkey: string; isAdmin: boolean } } | null = null;
vi.mock("next-auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next-auth")>()),
  getServerSession: vi.fn(async () => session),
}));
vi.mock("@/lib/ark/operator", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ark/operator")>()),
  getOperatorInfo: vi.fn(async () => ({ dust: 330 })),
}));
const fiat = vi.hoisted(() => ({ on: true }));
vi.mock("@/lib/fiat-pricing", () => ({
  get FIAT_PRICING_ENABLED() {
    return fiat.on;
  },
}));
const feeAction = vi.hoisted(() => ({ id: 0 }));
vi.mock("@/lib/backend/query-settings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/backend/query-settings")>()),
  getFeeConfig: vi.fn(async () => ({ feeBps: 250, feeAddressActionId: feeAction.id })),
}));

type Db = typeof import("@/db").db;
let db: Db;
let route: typeof import("@/app/api/merchant/payments/route");

const PATH = "/api/merchant/payments";
const SIGNER_HEADER = "x-request-pubkey";
const BODY = { amount: 100_000, description: "Two coffees" };

beforeAll(async () => {
  ({ db } = await import("@/db"));
  route = await import("@/app/api/merchant/payments/route");
});

let key: ReturnType<typeof testKey>;
const defaults = { perMinute: config.dashboardPaymentsPerMinute, open: config.maxOpenPayments };
beforeEach(async () => {
  config.dashboardPaymentsPerMinute = defaults.perMinute;
  config.maxOpenPayments = defaults.open;
  await db.payment.deleteMany();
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
  feeAction.id = action.id;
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

const ctx = { params: Promise.resolve({}) };
function create(asApp = false) {
  const req = signedRequest({ privateKey: key.privateKey, path: PATH, body: BODY });
  if (asApp) req.headers.set(SIGNER_HEADER, key.pubkey);
  return route.POST(req, ctx);
}
const stored = () =>
  db.signedAction.count({ where: { pubkey: key.pubkey, method: "POST", path: PATH } });

describe("POST /api/merchant/payments: limits", () => {
  it("a session over its budget gets 429 before anything is stored", async () => {
    config.dashboardPaymentsPerMinute = 2;
    expect((await create()).status).toBe(201);
    expect((await create()).status).toBe(201);
    expect((await create()).status).toBe(429);
    expect(await stored()).toBe(2);
    expect(await db.payment.count()).toBe(2);
  });

  it("the app (no session) shares the same budget", async () => {
    config.dashboardPaymentsPerMinute = 2;
    expect((await create()).status).toBe(201);
    session = null;
    expect((await create(true)).status).toBe(201);
    expect((await create(true)).status).toBe(429);
    expect(await db.payment.count()).toBe(2);
  });

  it("a request that only names a merchant does not spend its budget", async () => {
    config.dashboardPaymentsPerMinute = 1;
    session = null;
    const forged = signedRequest({ privateKey: testKey().privateKey, path: PATH, body: BODY });
    forged.headers.set(SIGNER_HEADER, key.pubkey);
    expect((await route.POST(forged, ctx)).status).toBe(401);
    expect((await create(true)).status).toBe(201);
  });

  it("401 without a session or a signer header", async () => {
    session = null;
    expect((await create()).status).toBe(401);
  });

  it("429 at the cap of open links", async () => {
    config.maxOpenPayments = 1;
    expect((await create()).status).toBe(201);
    const refused = await create();
    expect(refused.status).toBe(429);
    expect((await refused.json()).error).toMatch(/1 open payment link/);
  });
});

describe("POST /api/merchant/payments: a price in a currency", () => {
  const price = { currency: "USD", value: 1_250 };
  const priced = (asApp: boolean) => {
    const req = signedRequest({
      privateKey: key.privateKey,
      path: PATH,
      body: { price, description: "Lunch", successUrl: null, cancelUrl: null },
    });
    if (asApp) req.headers.set(SIGNER_HEADER, key.pubkey);
    return route.POST(req, ctx);
  };

  it("creates it for the dashboard and the app, and refuses both with the feature off", async () => {
    for (const asApp of [false, true]) {
      if (asApp) session = null;
      fiat.on = true;
      const res = await priced(asApp);
      expect(res.status).toBe(201);
      expect(await res.json()).toMatchObject({ amount: null, fee: null, price, rate: null });
      fiat.on = false;
      const off = await priced(asApp);
      expect(off.status).toBe(422);
      expect(await off.json()).toEqual({ error: "Prices in a currency are not available yet" });
    }
    expect(await db.payment.count()).toBe(2);
    fiat.on = true;
  });
});
