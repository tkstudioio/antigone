import { beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { SIGNED_REQUEST_TTL_MS } from "@/lib/auth/signed-envelope";
import { signedRequest, testKey } from "@/test/sign-request";

const PATH = "/api/test/echo";
const ctx = { params: Promise.resolve({}) };

type Db = typeof import("@/db").db;
let db: Db;
let route: (req: ReturnType<typeof signedRequest>, c: typeof ctx) => Promise<Response>;
let signedRoute: typeof import("@/lib/auth/signed-route").signedRoute;

beforeAll(async () => {
  process.env.NEXTAUTH_SECRET = "test-secret";
  ({ db } = await import("@/db"));
  ({ signedRoute } = await import("@/lib/auth/signed-route"));
  route = signedRoute({
    schema: z.object({ pubkey: z.string(), note: z.string() }),
    signer: "body-pubkey",
    handler: ({ payload }) => Response.json({ ok: payload.note }),
  });
});

describe("signedRoute (body-pubkey)", () => {
  it("accepts a fresh signed request and stores exactly one SignedAction", async () => {
    const { privateKey, pubkey } = testKey();
    const nonce = crypto.randomUUID();
    const res = await route(
      signedRequest({ privateKey, path: PATH, body: { pubkey, note: "hi" }, nonce }),
      ctx
    );
    expect(res.status).toBe(200);
    expect(await db.signedAction.count({ where: { nonce } })).toBe(1);
  });

  it("rejects a replayed identical request with 409", async () => {
    const { privateKey, pubkey } = testKey();
    const args = {
      privateKey,
      path: PATH,
      body: { pubkey, note: "x" },
      nonce: crypto.randomUUID(),
    };
    expect((await route(signedRequest(args), ctx)).status).toBe(200);
    expect((await route(signedRequest(args), ctx)).status).toBe(409);
  });

  it("rejects a stale timestamp with 401", async () => {
    const { privateKey, pubkey } = testKey();
    const ts = Date.now() - SIGNED_REQUEST_TTL_MS - 1_000;
    const res = await route(
      signedRequest({ privateKey, path: PATH, body: { pubkey, note: "x" }, ts }),
      ctx
    );
    expect(res.status).toBe(401);
  });

  it("rejects a tampered body with 401", async () => {
    const { privateKey, pubkey } = testKey();
    const res = await route(
      signedRequest({
        privateKey,
        path: PATH,
        body: { pubkey, note: "x" },
        sendBody: { pubkey, note: "evil" },
      }),
      ctx
    );
    expect(res.status).toBe(401);
  });
});

describe("signedRoute limits (nothing is stored before they pass)", () => {
  it("rejects a JSON body over the default 32 KiB cap with 413", async () => {
    const { privateKey, pubkey } = testKey();
    const nonce = crypto.randomUUID();
    const body = { pubkey, note: "x".repeat(33 * 1024) };
    const res = await route(signedRequest({ privateKey, path: PATH, body, nonce }), ctx);
    expect(res.status).toBe(413);
    expect(await db.signedAction.count({ where: { nonce } })).toBe(0);
  });

  it("checks the bytes actually read when Content-Length is missing", async () => {
    const { privateKey, pubkey } = testKey();
    const nonce = crypto.randomUUID();
    const req = signedRequest({ privateKey, path: PATH, body: { pubkey, note: "x" }, nonce });
    req.headers.delete("content-length");
    const small = signedRoute({
      schema: z.object({ pubkey: z.string(), note: z.string() }),
      signer: "body-pubkey",
      maxBytes: 8,
      handler: () => Response.json({ ok: true }),
    });
    expect((await small(req, ctx)).status).toBe(413);
    expect(await db.signedAction.count({ where: { nonce } })).toBe(0);
  });

  it("rejects a malformed nonce with 401", async () => {
    const { privateKey, pubkey } = testKey();
    const nonce = "bad nonce!";
    const body = { pubkey, note: "x" };
    const res = await route(signedRequest({ privateKey, path: PATH, body, nonce }), ctx);
    expect(res.status).toBe(401);
    expect(await db.signedAction.count({ where: { nonce } })).toBe(0);
  });

  it("rejects a malformed body pubkey with 400 before storing anything", async () => {
    const { privateKey, pubkey } = testKey();
    const nonce = crypto.randomUUID();
    const body = { pubkey: pubkey.toUpperCase(), note: "x" };
    const res = await route(signedRequest({ privateKey, path: PATH, body, nonce }), ctx);
    expect(res.status).toBe(400);
    expect(await db.signedAction.count({ where: { nonce } })).toBe(0);
  });
});

describe("signedRoute pre-storage rate limit (public body-pubkey routes)", () => {
  const limited = () =>
    signedRoute({
      schema: z.object({ pubkey: z.string(), note: z.string() }),
      signer: "body-pubkey",
      rateLimit: { name: "test-limited", limit: 2, windowMs: 60_000 },
      handler: () => Response.json({ ok: true }),
    });

  function fromIp(ip: string, nonce = crypto.randomUUID()) {
    const { privateKey, pubkey } = testKey();
    const req = signedRequest({ privateKey, path: PATH, body: { pubkey, note: "x" }, nonce });
    req.headers.set("x-forwarded-for", `${ip}, 10.0.0.1`);
    return req;
  }

  it("answers 429 past the per-IP limit and stores nothing for the refused request", async () => {
    const handler = limited();
    expect((await handler(fromIp("203.0.113.7"), ctx)).status).toBe(200);
    expect((await handler(fromIp("203.0.113.7"), ctx)).status).toBe(200);
    const nonce = crypto.randomUUID();
    expect((await handler(fromIp("203.0.113.7", nonce), ctx)).status).toBe(429);
    expect(await db.signedAction.count({ where: { nonce } })).toBe(0);
    // Another client IP has its own bucket.
    expect((await handler(fromIp("203.0.113.8"), ctx)).status).toBe(200);
  });

  it("applies a default limit to every body-pubkey route", async () => {
    // `route` (above) sets no rule: the default public bucket still caps one IP.
    let last = 200;
    for (let i = 0; i < 40 && last === 200; i++) {
      last = (await route(fromIp("203.0.113.9"), ctx)).status;
    }
    expect(last).toBe(429);
  });
});

// The receipt's release: signed by the buyer key the payment's contract names (Payment.buyerPubkey
// of the route's `id`), never by a key the request brings along.
describe("signedRoute (payment-buyer)", () => {
  const merchant = testKey();
  const buyer = testKey();
  let withBuyer: string;
  let withoutBuyer: string;
  let buyerRoute: ReturnType<typeof signedRoute>;

  async function payment(id: string, buyerPubkey: string | null) {
    await db.payment.create({
      data: {
        id,
        merchantPubkey: merchant.pubkey,
        nonce: "00".repeat(32),
        amount: 1000,
        fee: 330,
        feeBps: 100,
        description: "test",
        successUrl: "https://example.com/ok",
        cancelUrl: "https://example.com/cancel",
        artifact: "{}",
        disputedArtifact: "{}",
        expiresAt: new Date(Date.now() + 60_000),
        buyerPubkey,
      },
    });
  }

  beforeAll(async () => {
    const action = await db.signedAction.create({
      data: {
        pubkey: merchant.pubkey,
        method: "PUT",
        path: "/api/merchant/settings",
        ts: BigInt(Date.now()),
        nonce: crypto.randomUUID(),
        bodySha256: "00",
        signature: "00",
      },
    });
    await db.account.create({ data: { pubkey: merchant.pubkey, username: "m" } });
    await db.merchant.create({
      data: {
        pubkey: merchant.pubkey,
        displayName: "m",
        payoutAddress: "tark1x",
        settingsActionId: action.id,
      },
    });
    withBuyer = "pay_" + crypto.randomUUID().replaceAll("-", "");
    withoutBuyer = "pay_" + crypto.randomUUID().replaceAll("-", "");
    await payment(withBuyer, buyer.pubkey);
    await payment(withoutBuyer, null);
    buyerRoute = signedRoute({
      schema: z.object({ note: z.string() }),
      signer: "payment-buyer",
      handler: ({ pubkey, params }) => Response.json({ pubkey, id: params.id }),
    });
  });

  const call = (key: { privateKey: string }, id: string, nonce = crypto.randomUUID()) =>
    buyerRoute(
      signedRequest({
        privateKey: key.privateKey,
        path: `/api/pay/${id}/release`,
        body: { note: "x" },
        nonce,
      }),
      { params: Promise.resolve({ id }) }
    );

  it("accepts the payment's buyer key", async () => {
    const res = await call(buyer, withBuyer);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ pubkey: buyer.pubkey, id: withBuyer });
  });

  it("rejects the merchant's key and stores nothing", async () => {
    const nonce = crypto.randomUUID();
    expect((await call(merchant, withBuyer, nonce)).status).toBe(401);
    expect(await db.signedAction.count({ where: { nonce } })).toBe(0);
  });

  it("rejects any key for a payment without a buyer, and an unknown payment", async () => {
    for (const key of [buyer, merchant, testKey()]) {
      const nonce = crypto.randomUUID();
      expect((await call(key, withoutBuyer, nonce)).status).toBe(409);
      expect(await db.signedAction.count({ where: { nonce } })).toBe(0);
    }
    const nonce = crypto.randomUUID();
    expect((await call(buyer, "pay_" + "0".repeat(32), nonce)).status).toBe(404);
    expect(await db.signedAction.count({ where: { nonce } })).toBe(0);
  });
});

// The mobile app signs with `x-request-pubkey` and no session. Only a `createsMerchant` route lets a
// key without a Merchant row through: a registered account that is not the arbiter.
describe("signedRoute (merchant, header key)", () => {
  const admin = testKey();
  const registered = testKey();
  const stranger = testKey();
  const merchantKey = testKey();
  const MPATH = "/api/test/merchant";
  let creating: ReturnType<typeof signedRoute>;
  let plain: ReturnType<typeof signedRoute>;

  const call = (
    handler: ReturnType<typeof signedRoute>,
    key: { privateKey: string; pubkey: string },
    nonce = crypto.randomUUID()
  ) => {
    const req = signedRequest({ privateKey: key.privateKey, path: MPATH, body: {}, nonce });
    req.headers.set("x-request-pubkey", key.pubkey);
    req.headers.set("x-forwarded-for", `198.51.100.${Math.floor(Math.random() * 250) + 1}`);
    return handler(req, ctx);
  };

  beforeAll(async () => {
    process.env.ADMIN_PUBKEY = admin.pubkey;
    await db.account.createMany({
      data: [
        { pubkey: admin.pubkey, username: "arbiter" },
        { pubkey: registered.pubkey, username: "reg" },
        { pubkey: merchantKey.pubkey, username: "mer" },
      ],
    });
    const action = await db.signedAction.create({
      data: {
        pubkey: merchantKey.pubkey,
        method: "PUT",
        path: "/api/merchant/settings",
        ts: BigInt(Date.now()),
        nonce: crypto.randomUUID(),
        bodySha256: "00",
        signature: "00",
      },
    });
    await db.merchant.create({
      data: {
        pubkey: merchantKey.pubkey,
        displayName: "m",
        payoutAddress: "tark1x",
        settingsActionId: action.id,
      },
    });
    const options = {
      schema: z.object({}),
      signer: "merchant" as const,
      handler: ({ pubkey }: { pubkey: string }) => Response.json({ pubkey }),
    };
    creating = signedRoute({ ...options, createsMerchant: true });
    plain = signedRoute(options);
  });

  it("lets a registered account without a merchant row through a createsMerchant route", async () => {
    const nonce = crypto.randomUUID();
    const res = await call(creating, registered, nonce);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ pubkey: registered.pubkey });
    expect(await db.signedAction.count({ where: { nonce } })).toBe(1);
  });

  it("refuses an unregistered key with 403 and stores nothing", async () => {
    const nonce = crypto.randomUUID();
    const res = await call(creating, stranger, nonce);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "Register this account first" });
    expect(await db.signedAction.count({ where: { nonce } })).toBe(0);
  });

  it("refuses the arbiter key with 403 and stores nothing", async () => {
    const nonce = crypto.randomUUID();
    const res = await call(creating, admin, nonce);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "The arbiter account cannot be a merchant" });
    expect(await db.signedAction.count({ where: { nonce } })).toBe(0);
  });

  it("refuses a key without a merchant row on any other merchant route", async () => {
    const nonce = crypto.randomUUID();
    const res = await call(plain, registered, nonce);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({
      error: "Not a merchant: save your business name and payout address first",
    });
    expect(await db.signedAction.count({ where: { nonce } })).toBe(0);
  });

  it("still verifies the signature for an existing merchant", async () => {
    expect((await call(plain, merchantKey)).status).toBe(200);
    const req = signedRequest({ privateKey: registered.privateKey, path: MPATH, body: {} });
    req.headers.set("x-request-pubkey", merchantKey.pubkey);
    expect((await plain(req, ctx)).status).toBe(401);
  });
});
