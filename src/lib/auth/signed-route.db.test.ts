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
