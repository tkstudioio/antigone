import { beforeAll, describe, expect, it } from "vitest";
import { signedRequest, testKey } from "@/test/sign-request";

// The app's signed reads: POST /api/merchant/payments/read and /[id]/read, signed with the
// merchant key and `x-request-pubkey` (no session).

type Db = typeof import("@/db").db;
let db: Db;
let LIST: typeof import("@/app/api/merchant/payments/read/route").POST;
let DETAIL: typeof import("@/app/api/merchant/payments/[id]/read/route").POST;

const mine = testKey();
const other = testKey();
let ownId: string;
let otherId: string;
let ipSeq = 0;

function signed(path: string, key: typeof mine, body: unknown = {}) {
  const req = signedRequest({ privateKey: key.privateKey, path, body });
  req.headers.set("x-request-pubkey", key.pubkey);
  req.headers.set("x-forwarded-for", `198.51.100.${++ipSeq}`);
  return req;
}

async function makeMerchant(key: typeof mine, name: string) {
  const action = await db.signedAction.create({
    data: {
      pubkey: key.pubkey,
      method: "PUT",
      path: "/api/merchant/settings",
      ts: BigInt(Date.now()),
      nonce: crypto.randomUUID(),
      bodySha256: "00",
      signature: "00",
    },
  });
  await db.account.create({ data: { pubkey: key.pubkey, username: name } });
  await db.merchant.create({
    data: {
      pubkey: key.pubkey,
      displayName: name,
      payoutAddress: "tark1x",
      settingsActionId: action.id,
    },
  });
}

async function makePayment(key: typeof mine) {
  const id = "pay_" + crypto.randomUUID().replaceAll("-", "");
  await db.payment.create({
    data: {
      id,
      merchantPubkey: key.pubkey,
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
    },
  });
  return id;
}

beforeAll(async () => {
  process.env.NEXTAUTH_SECRET = "test-secret";
  ({ db } = await import("@/db"));
  ({ POST: LIST } = await import("@/app/api/merchant/payments/read/route"));
  ({ POST: DETAIL } = await import("@/app/api/merchant/payments/[id]/read/route"));
  await makeMerchant(mine, "mine");
  await makeMerchant(other, "other");
  ownId = await makePayment(mine);
  otherId = await makePayment(other);
});

const detail = (id: string, key: typeof mine) =>
  DETAIL(signed(`/api/merchant/payments/${id}/read`, key), { params: Promise.resolve({ id }) });
const list = (key: typeof mine, body: unknown = {}) =>
  LIST(signed("/api/merchant/payments/read", key, body), { params: Promise.resolve({}) });

describe("POST /api/merchant/payments/read", () => {
  it("lists only the signer's payments, uncached", async () => {
    const res = await list(mine);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const json = await res.json();
    expect(json.data.map((p: { id: string }) => p.id)).toEqual([ownId]);
    expect(json.total).toBe(1);
  });

  it("leaves no permanent signed action behind", async () => {
    const where = { pubkey: mine.pubkey };
    const before = await db.signedAction.count({ where });
    expect((await list(mine)).status).toBe(200);
    expect((await detail(ownId, mine)).status).toBe(200);
    expect(await db.signedAction.count({ where })).toBe(before);
  });

  it("answers 422 for a bad body", async () => {
    expect((await list(mine, { page: 0 })).status).toBe(422);
  });

  it("refuses a key that is not a merchant with 403", async () => {
    expect((await list(testKey())).status).toBe(403);
  });
});

describe("POST /api/merchant/payments/[id]/read", () => {
  it("answers the signer's payment", async () => {
    const res = await detail(ownId, mine);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect((await res.json()).id).toBe(ownId);
  });

  it("answers 404 for another merchant's payment and for an unknown one", async () => {
    const res = await detail(otherId, mine);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Payment not found" });
    expect((await detail("pay_" + "0".repeat(32), mine)).status).toBe(404);
  });

  it("answers 422 for a non-empty body", async () => {
    const id = ownId;
    const res = await DETAIL(signed(`/api/merchant/payments/${id}/read`, mine, { x: 1 }), {
      params: Promise.resolve({ id }),
    });
    expect(res.status).toBe(422);
  });
});
