import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { signedRequest, testKey } from "@/test/sign-request";

let session: { user: { pubkey: string; isAdmin: boolean } } | null = null;
vi.mock("next-auth", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getServerSession: vi.fn(async () => session),
}));

const PATH = "/api/merchant/webhook-secret/reveal";
const SECRET = "whsec_reveal_test";

let db: typeof import("@/db").db;
let reveal: typeof import("./route");
let rotate: typeof import("../route");
let key: ReturnType<typeof testKey>;
let ip = 0;

beforeAll(async () => {
  process.env.AT_REST_KEY = Buffer.alloc(32, 7).toString("base64");
  ({ db } = await import("@/db"));
  reveal = await import("./route");
  rotate = await import("../route");
});

beforeEach(async () => {
  const { encryptString, webhookSecretContext } = await import("@/lib/crypto/symmetric");
  key = testKey();
  const { pubkey } = key;
  await db.account.create({ data: { pubkey, username: "merchant" } });
  const action = await db.signedAction.create({
    data: {
      pubkey,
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
      pubkey,
      displayName: "Shop",
      payoutAddress: "tark1x",
      settingsActionId: action.id,
      webhookSecretEnc: encryptString(SECRET, webhookSecretContext(pubkey)),
    },
  });
  session = { user: { pubkey, isAdmin: false } };
  ip++;
});

function call(privateKey = key.privateKey) {
  const req = signedRequest({ privateKey, path: PATH, body: {} });
  req.headers.set("x-forwarded-for", `203.0.113.${ip}`);
  return reveal.POST(req, { params: Promise.resolve({}) });
}

describe("POST /api/merchant/webhook-secret/reveal", () => {
  it("answers the secret to a request signed by the merchant key, never to be cached", async () => {
    const response = await call();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ secret: SECRET });
    expect(response.headers.get("cache-control")).toBe("no-store");
    const evidence = await db.signedAction.findFirstOrThrow({
      where: { pubkey: key.pubkey, path: PATH },
    });
    expect(evidence.body).toBeNull();
  });

  it("refuses a session without the key (a stolen or forged cookie)", async () => {
    expect((await call(testKey().privateKey)).status).toBe(401);
    const unsigned = signedRequest({ privateKey: key.privateKey, path: PATH, body: {} });
    unsigned.headers.delete("x-request-signature");
    expect((await reveal.POST(unsigned, { params: Promise.resolve({}) })).status).toBe(401);
    session = null;
    expect((await call()).status).toBe(401);
  });

  it("has no session GET any more", () => {
    expect(rotate).not.toHaveProperty("GET");
    expect(reveal).not.toHaveProperty("GET");
  });

  it("is rate-limited", async () => {
    for (let i = 0; i < 10; i++) expect((await call()).status).toBe(200);
    expect((await call()).status).toBe(429);
  });
});
