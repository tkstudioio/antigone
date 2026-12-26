import { NextRequest } from "next/server";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { signMessage } from "@/lib/auth/signature";
import {
  bodySha256Hex,
  canonicalSignedMessage,
  SIGNED_REQUEST_TTL_MS,
} from "@/lib/auth/signed-envelope";
import { signedRequest, testKey } from "@/test/sign-request";

// The session boundary: the dashboard's cookie, set per test (null: signed out).
const session = vi.hoisted(() => ({ pubkey: null as string | null }));
vi.mock("@/lib/auth/session", () => ({
  requireSessionRoute: async () =>
    session.pubkey
      ? { ok: true, session: { user: { pubkey: session.pubkey, username: "u", isAdmin: false } } }
      : { ok: false, response: Response.json({ error: "Unauthorized" }, { status: 401 }) },
  requireAdminRoute: async () => ({
    ok: true,
    session: { user: { pubkey: session.pubkey, username: "a", isAdmin: true } },
  }),
}));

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

describe("signedRoute audience", () => {
  const stored = (nonce: string) => db.signedAction.findUnique({ where: { nonce } });
  afterEach(() => vi.unstubAllEnvs());

  it("stores the audience with the evidence", async () => {
    const { privateKey, pubkey } = testKey();
    const nonce = crypto.randomUUID();
    const body = { pubkey, note: "hi" };
    expect((await route(signedRequest({ privateKey, path: PATH, body, nonce }), ctx)).status).toBe(
      200
    );
    expect((await stored(nonce))?.audience).toBe("http://localhost:3000");
  });

  it("refuses a request signed for another deployment, also when the header lies", async () => {
    const { privateKey, pubkey } = testKey();
    const nonce = crypto.randomUUID();
    const args = { privateKey, path: PATH, body: { pubkey, note: "x" }, nonce };
    const preview = "https://preview.example";
    const honest = await route(signedRequest({ ...args, audience: preview }), ctx);
    expect(honest.status).toBe(401);
    expect((await honest.json()).error).toContain("http://localhost:3000");
    const lying = await route(
      signedRequest({ ...args, audience: preview, claimedAudience: "http://localhost:3000" }),
      ctx
    );
    expect(lying.status).toBe(401);
    expect(await lying.json()).toEqual({ error: "Invalid signature" });
    expect(await stored(nonce)).toBeNull();
  });

  it("does not accept a request signed for a previous origin", async () => {
    vi.stubEnv("APP_URL", "https://pay.example");
    vi.stubEnv("NEXT_PUBLIC_PREVIOUS_ORIGINS", "https://old.example");
    const { privateKey, pubkey } = testKey();
    const args = { privateKey, path: PATH, body: { pubkey, note: "x" } };
    const old = signedRequest({ ...args, audience: "https://old.example" });
    expect((await route(old, ctx)).status).toBe(401);
    const lying = { audience: "https://old.example", claimedAudience: "https://pay.example" };
    expect((await route(signedRequest({ ...args, ...lying }), ctx)).status).toBe(401);
  });

  it("refuses a request without the audience header (an old client)", async () => {
    const { privateKey, pubkey } = testKey();
    const req = signedRequest({ privateKey, path: PATH, body: { pubkey, note: "x" } });
    req.headers.delete("x-request-audience");
    expect((await route(req, ctx)).status).toBe(401);
  });

  it("uses APP_URL, never the request's host, and answers 503 without it in production", async () => {
    const { privateKey, pubkey } = testKey();
    const args = { privateKey, path: PATH, body: { pubkey, note: "x" } };
    vi.stubEnv("APP_URL", "https://pay.example/");
    expect((await route(signedRequest(args), ctx)).status).toBe(200);
    // The test request's own host.
    const byHost = signedRequest({ ...args, audience: "http://localhost" });
    expect((await route(byHost, ctx)).status).toBe(401);
    const req = signedRequest(args);
    vi.stubEnv("APP_URL", "");
    vi.stubEnv("NODE_ENV", "production");
    expect((await route(req, ctx)).status).toBe(503);
  });
});

describe("signedRoute body bytes", () => {
  /** A request correctly signed over exactly `bytes`. */
  function signedBytes(key: { privateKey: string }, bytes: Uint8Array, nonce: string) {
    const ts = Date.now();
    const signature = signMessage(
      canonicalSignedMessage({
        audience: "http://localhost:3000",
        method: "POST",
        path: PATH,
        ts,
        nonce,
        bodySha256: bodySha256Hex(bytes),
      }),
      key.privateKey
    );
    return new NextRequest(`http://localhost${PATH}`, {
      method: "POST",
      headers: {
        "x-request-signature": signature,
        "x-request-timestamp": String(ts),
        "x-request-nonce": nonce,
        "x-request-audience": "http://localhost:3000",
      },
      body: bytes as BodyInit,
    });
  }

  it("refuses a BOM and invalid UTF-8 with 400: the stored text would not hash to the bytes", async () => {
    const key = testKey();
    const text = JSON.stringify({ pubkey: key.pubkey, note: "é?" });
    const plain = new TextEncoder().encode(text);
    const bom = new Uint8Array([0xef, 0xbb, 0xbf, ...plain]);
    const invalid = plain.slice();
    invalid[invalid.lastIndexOf("?".charCodeAt(0))] = 0xff;
    for (const bytes of [bom, invalid]) {
      const nonce = crypto.randomUUID();
      expect((await route(signedBytes(key, bytes, nonce), ctx)).status).toBe(400);
      expect(await db.signedAction.count({ where: { nonce } })).toBe(0);
    }
    const nonce = crypto.randomUUID();
    expect((await route(signedBytes(key, plain, nonce), ctx)).status).toBe(200);
    const row = await db.signedAction.findUniqueOrThrow({ where: { nonce } });
    expect(row.body).toBe(text);
    expect(bodySha256Hex(new TextEncoder().encode(row.body!))).toBe(row.bodySha256);
  });

  /** A signed request whose body is `stream`. */
  function streamed(stream: ReadableStream<Uint8Array>, ip?: string) {
    const { privateKey, pubkey } = testKey();
    const signed = signedRequest({ privateKey, path: PATH, body: { pubkey, note: "x" } });
    if (ip) signed.headers.set("x-forwarded-for", ip);
    return new NextRequest(signed.url, {
      method: "POST",
      headers: signed.headers,
      body: stream,
      duplex: "half",
    });
  }

  it("answers 408 when the body does not arrive in time", async () => {
    const { BODY_READ_TIMEOUT_MS } = await import("@/lib/auth/signed-route");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      let cancelled = false;
      const stalled = new ReadableStream<Uint8Array>({
        start: (controller) => controller.enqueue(new Uint8Array([0x7b])),
        cancel: () => {
          cancelled = true;
        },
      });
      const pending = route(streamed(stalled), ctx);
      await vi.advanceTimersByTimeAsync(BODY_READ_TIMEOUT_MS);
      expect((await pending).status).toBe(408);
      expect(cancelled).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("answers 429 without reading the body once the client IP is over its budget", async () => {
    const one = signedRoute({
      schema: z.object({ pubkey: z.string(), note: z.string() }),
      signer: "body-pubkey",
      rateLimit: { name: "test-before-body", limit: 1, windowMs: 60_000 },
      handler: () => Response.json({ ok: true }),
    });
    const { privateKey, pubkey } = testKey();
    const first = signedRequest({ privateKey, path: PATH, body: { pubkey, note: "x" } });
    first.headers.set("x-forwarded-for", "203.0.113.50");
    expect((await one(first, ctx)).status).toBe(200);

    let pulled = 0;
    const body = new ReadableStream<Uint8Array>(
      {
        pull: () => {
          pulled += 1;
        },
      },
      { highWaterMark: 0 }
    );
    expect((await one(streamed(body, "203.0.113.50"), ctx)).status).toBe(429);
    expect(pulled).toBe(0);
  });
});

describe("signedRoute nonce use", () => {
  const schema = z.object({ pubkey: z.string() });
  const rateLimit = { name: "test-nonce", limit: 1000, windowMs: 60_000 };
  const once = () => {
    const { privateKey, pubkey } = testKey();
    return { privateKey, path: PATH, body: { pubkey }, nonce: crypto.randomUUID(), ts: Date.now() };
  };

  it("lets exactly one of several concurrent copies of a request through", async () => {
    for (const evidence of [true, false]) {
      let handled = 0;
      const handler = () => {
        handled += 1;
        return Response.json({ ok: true });
      };
      const r = signedRoute({ schema, signer: "body-pubkey", evidence, rateLimit, handler });
      const args = once();
      const responses = await Promise.all(
        Array.from({ length: 5 }, () => r(signedRequest(args), ctx))
      );
      expect(responses.map((res) => res.status).sort()).toEqual([200, 409, 409, 409, 409]);
      expect(handled).toBe(1);
    }
  });

  it("keeps the nonce used when the handler throws after the store", async () => {
    for (const evidence of [true, false]) {
      let handled = 0;
      const handler = (): Response => {
        handled += 1;
        throw new Error("boom");
      };
      const r = signedRoute({ schema, signer: "body-pubkey", evidence, rateLimit, handler });
      const args = once();
      await expect(r(signedRequest(args), ctx)).rejects.toThrow("boom");
      expect((await r(signedRequest(args), ctx)).status).toBe(409);
      expect(handled).toBe(1);
    }
  });
});

describe("signedRoute payload validation", () => {
  it("answers 422 and stores nothing for a signed body the schema refuses", async () => {
    const { privateKey, pubkey } = testKey();
    const nonce = crypto.randomUUID();
    const args = { privateKey, path: PATH, body: { pubkey, note: 1 }, nonce };
    expect((await route(signedRequest(args), ctx)).status).toBe(422);
    expect((await route(signedRequest(args), ctx)).status).toBe(422);
    expect(await db.signedAction.count({ where: { nonce } })).toBe(0);
  });

  it("checks the signature before it reports what is wrong with the body", async () => {
    const { pubkey } = testKey();
    const body = { pubkey, note: 1 };
    const res = await route(
      signedRequest({ privateKey: testKey().privateKey, path: PATH, body }),
      ctx
    );
    expect(res.status).toBe(401);
  });
});

describe("signedRoute with evidence: false (signed reads)", () => {
  const READ = "/api/test/read";
  let read: ReturnType<typeof signedRoute>;
  const actions: unknown[] = [];

  beforeAll(() => {
    read = signedRoute({
      schema: z.object({ pubkey: z.string() }),
      signer: "body-pubkey",
      evidence: false,
      rateLimit: { name: "test-read", limit: 1000, windowMs: 60_000 },
      handler: ({ action }) => {
        actions.push(action);
        return Response.json({ ok: true });
      },
    });
  });

  it("keeps only the nonce, refuses a replay and gives the handler no action", async () => {
    const { privateKey, pubkey } = testKey();
    const nonce = crypto.randomUUID();
    const ts = Date.now();
    const args = { privateKey, path: READ, body: { pubkey }, nonce, ts };
    expect((await read(signedRequest(args), ctx)).status).toBe(200);
    expect(actions.at(-1)).toBeNull();
    const replay = await read(signedRequest(args), ctx);
    expect(replay.status).toBe(409);
    expect(await replay.json()).toEqual({ error: "Replay detected" });
    expect(await db.signedAction.count({ where: { nonce } })).toBe(0);
    const row = await db.signedNonce.findUniqueOrThrow({ where: { nonce } });
    // Kept for longer than the request can stay fresh.
    expect(row.expiresAt.getTime()).toBeGreaterThan(ts + SIGNED_REQUEST_TTL_MS);
  });

  it("prunes expired nonces in bounded batches and keeps the live ones", async () => {
    const { NONCE_PRUNE_BATCH } = await import("@/lib/auth/signed-route");
    await db.signedNonce.deleteMany();
    const expired = Array.from({ length: NONCE_PRUNE_BATCH + 5 }, (_, i) => ({
      nonce: `expired-${i}`,
      expiresAt: new Date(Date.now() - 1000),
    }));
    await db.signedNonce.createMany({ data: expired });
    const call = async () => {
      const { privateKey, pubkey } = testKey();
      const res = await read(signedRequest({ privateKey, path: READ, body: { pubkey } }), ctx);
      expect(res.status).toBe(200);
    };
    await call();
    expect(await db.signedNonce.count()).toBe(5 + 1);
    await call();
    expect(await db.signedNonce.count()).toBe(2);
  });
});

// The arbiter decides disputes, so its key is never a merchant's: not from the dashboard's session,
// and not as the other-parity twin of ADMIN_PUBKEY (same x-only key, so the same signatures).
describe("signedRoute (the arbiter is never a merchant)", () => {
  const admin = testKey();
  const twin = { privateKey: admin.privateKey, pubkey: `03${admin.pubkey.slice(2)}` };
  const SPATH = "/api/test/arbiter";
  const handler = () => Response.json({ ok: true });
  const schema = z.object({});
  let savedAdmin: string | undefined;

  beforeAll(async () => {
    // `getAdminPubkey` is memoized: load fresh modules that see this admin key.
    vi.resetModules();
    savedAdmin = process.env.ADMIN_PUBKEY;
    process.env.ADMIN_PUBKEY = admin.pubkey;
    await db.account.create({ data: { pubkey: twin.pubkey, username: "twin" } });
  });

  async function call(
    key: { privateKey: string; pubkey: string },
    signer: "session" | "merchant" | "admin",
    header: boolean
  ) {
    const fresh = (await import("@/lib/auth/signed-route")).signedRoute;
    const nonce = crypto.randomUUID();
    const req = signedRequest({ privateKey: key.privateKey, path: SPATH, body: {}, nonce });
    if (header) req.headers.set("x-request-pubkey", key.pubkey);
    else session.pubkey = key.pubkey;
    try {
      const res =
        signer === "merchant"
          ? await fresh({ schema, signer, createsMerchant: true, handler })(req, ctx)
          : await fresh({ schema, signer, handler })(req, ctx);
      return { status: res.status, stored: await db.signedAction.count({ where: { nonce } }) };
    } finally {
      session.pubkey = null;
    }
  }

  it("refuses the arbiter key and its twin on every merchant path, storing nothing", async () => {
    for (const key of [admin, twin]) {
      expect(await call(key, "session", false)).toEqual({ status: 403, stored: 0 });
      expect(await call(key, "merchant", false)).toEqual({ status: 403, stored: 0 });
      expect(await call(key, "merchant", true)).toEqual({ status: 403, stored: 0 });
    }
  });

  it("still lets the arbiter sign admin actions and other accounts act by session", async () => {
    expect(await call(admin, "admin", false)).toEqual({ status: 200, stored: 1 });
    expect(await call(testKey(), "session", false)).toEqual({ status: 200, stored: 1 });
  });

  it("never creates a merchant row for either key, and refuses their API keys", async () => {
    const { saveMerchantSettings } = await import("@/lib/backend/mutations-merchant");
    for (const key of [admin, twin]) {
      await expect(
        saveMerchantSettings(key.pubkey, { displayName: "x", payoutAddress: "tark1x" }, 1)
      ).rejects.toThrow("arbiter");
    }
    const { generateApiKey } = await import("@/lib/api-keys");
    const { requireApiKey } = await import("@/lib/api-route");
    const { secret, prefix, hash } = generateApiKey(twin.pubkey);
    await db.apiKey.create({ data: { merchantPubkey: twin.pubkey, prefix, hash, name: "k" } });
    const auth = await requireApiKey(
      new Request("http://localhost/api/v1/payments", {
        headers: { authorization: `Bearer ${secret}` },
      })
    );
    expect(auth.ok ? 200 : auth.response.status).toBe(403);
    vi.resetModules();
    if (savedAdmin === undefined) delete process.env.ADMIN_PUBKEY;
    else process.env.ADMIN_PUBKEY = savedAdmin;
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

  it("stops reading a chunked body at the cap instead of buffering it all", async () => {
    const { privateKey, pubkey } = testKey();
    const signed = signedRequest({ privateKey, path: PATH, body: { pubkey, note: "x" } });
    let sent = 0;
    const chunk = new Uint8Array(8 * 1024);
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += chunk.length;
        // Far past the cap: a route that buffers everything reads all of it.
        if (sent > 4 * 1024 * 1024) controller.close();
        else controller.enqueue(chunk);
      },
    });
    const req = new NextRequest(signed.url, {
      method: "POST",
      headers: signed.headers,
      body: endless,
      duplex: "half",
    });
    req.headers.delete("content-length");
    expect((await route(req, ctx)).status).toBe(413);
    expect(sent).toBeLessThan(128 * 1024);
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
    req.headers.set("x-forwarded-for", `10.0.0.1, ${ip}`);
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
