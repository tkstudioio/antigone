import { beforeAll, describe, expect, it, vi } from "vitest";
import { signedRequest, testKey } from "@/test/sign-request";

vi.mock("@/lib/ark/operator", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ark/operator")>()),
  getOperatorInfo: vi.fn(async () => ({ dust: 330 })),
}));
// The id of a real signed action row (the FK target), set in beforeAll.
const feeAction = vi.hoisted(() => ({ id: 0 }));
vi.mock("@/lib/backend/query-settings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/backend/query-settings")>()),
  getFeeConfig: vi.fn(async () => ({
    feeBps: 250,
    feeAddress: "tark1fee",
    feeScript: "5120" + "ab".repeat(32),
    feeAddressActionId: feeAction.id,
  })),
}));

// The session the guards see: set per test.
let session: { user: { pubkey: string; isAdmin: boolean } } | null = null;
vi.mock("next-auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next-auth")>()),
  getServerSession: vi.fn(async () => session),
}));

type Db = typeof import("@/db").db;
let db: Db;
let suspend: typeof import("@/app/api/admin/merchants/[pubkey]/suspend/route");
let list: typeof import("@/app/api/admin/merchants/route");
let payments: typeof import("@/app/api/v1/payments/route");
let createApiKey: typeof import("@/lib/backend/mutations-api-keys").createApiKey;

const admin = testKey();

beforeAll(async () => {
  process.env.NEXTAUTH_SECRET = "test-secret";
  ({ db } = await import("@/db"));
  suspend = await import("@/app/api/admin/merchants/[pubkey]/suspend/route");
  list = await import("@/app/api/admin/merchants/route");
  payments = await import("@/app/api/v1/payments/route");
  ({ createApiKey } = await import("@/lib/backend/mutations-api-keys"));
  feeAction.id = (
    await db.signedAction.create({
      data: {
        pubkey: testKey().pubkey,
        method: "PUT",
        path: "/api/admin/settings",
        ts: BigInt(Date.now()),
        nonce: crypto.randomUUID(),
        bodySha256: "00",
        body: "{}",
        signature: "00",
      },
    })
  ).id;
});

async function merchant() {
  const { pubkey } = testKey();
  await db.account.create({ data: { pubkey, username: "merchant" } });
  const action = await db.signedAction.create({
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
  });
  await db.merchant.create({
    data: {
      pubkey,
      displayName: "Shop",
      payoutAddress: "tark1payout",
      settingsActionId: action.id,
    },
  });
  return { pubkey, secret: (await createApiKey(pubkey, "test"))!.secret };
}

function suspendCall(pubkey: string, suspended: boolean, signer = admin) {
  const path = `/api/admin/merchants/${pubkey}/suspend`;
  return suspend.POST(signedRequest({ privateKey: signer.privateKey, path, body: { suspended } }), {
    params: Promise.resolve({ pubkey }),
  });
}

const createPayment = (secret: string) =>
  payments.POST(
    new Request("http://localhost/api/v1/payments", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${secret}` },
      body: JSON.stringify({
        amount: 100_000,
        description: "Coffee",
        successUrl: "https://shop.example/ok",
        cancelUrl: "https://shop.example/cancel",
      }),
    })
  );

describe("admin merchant suspension", () => {
  it("suspend blocks the public API (403), unsuspend restores it", async () => {
    session = { user: { pubkey: admin.pubkey, isAdmin: true } };
    const { pubkey, secret } = await merchant();
    expect((await createPayment(secret)).status).toBe(201);

    expect((await suspendCall(pubkey, true)).status).toBe(200);
    expect((await db.merchant.findUnique({ where: { pubkey } }))?.suspendedAt).not.toBeNull();
    expect((await createPayment(secret)).status).toBe(403);

    expect((await suspendCall(pubkey, false)).status).toBe(200);
    expect((await db.merchant.findUnique({ where: { pubkey } }))?.suspendedAt).toBeNull();
    expect((await createPayment(secret)).status).toBe(201);
  });

  it("404 for an unknown merchant", async () => {
    session = { user: { pubkey: admin.pubkey, isAdmin: true } };
    expect((await suspendCall(testKey().pubkey, true)).status).toBe(404);
  });

  it("rejects a non-admin session (403) and no session (401), changing nothing", async () => {
    const { pubkey } = await merchant();
    const other = testKey();
    session = { user: { pubkey: other.pubkey, isAdmin: false } };
    expect((await suspendCall(pubkey, true, other)).status).toBe(403);
    session = null;
    expect((await suspendCall(pubkey, true)).status).toBe(401);
    expect((await db.merchant.findUnique({ where: { pubkey } }))?.suspendedAt).toBeNull();
  });

  it("lists merchants with their payment count and suspension, admin only", async () => {
    session = { user: { pubkey: admin.pubkey, isAdmin: true } };
    const { pubkey, secret } = await merchant();
    await createPayment(secret);
    await suspendCall(pubkey, true);

    const res = await list.GET(new Request("http://localhost/api/admin/merchants?page=1"));
    const json = await res.json();
    const row = json.data.find((m: { pubkey: string }) => m.pubkey === pubkey);
    expect(row).toMatchObject({ displayName: "Shop", paymentCount: 1 });
    expect(row.suspendedAt).toEqual(expect.any(String));
    expect(json.pageSize).toBe(20);

    session = { user: { pubkey: testKey().pubkey, isAdmin: false } };
    expect((await list.GET(new Request("http://localhost/api/admin/merchants"))).status).toBe(403);
  });
});
