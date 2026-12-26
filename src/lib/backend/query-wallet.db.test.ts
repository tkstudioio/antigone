import { beforeAll, describe, expect, it, vi } from "vitest";
import { testKey } from "@/test/sign-request";

let session: { user: { pubkey: string; isAdmin: boolean } } | null = null;
vi.mock("next-auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next-auth")>()),
  getServerSession: vi.fn(async () => session),
}));

type Db = typeof import("@/db").db;
let db: Db;
let route: typeof import("@/app/api/merchant/wallet/payments/route");

const mine = testKey();
const other = testKey();
const tx = (n: number) => n.toString(16).padStart(64, "0");

async function merchant(pubkey: string, name: string) {
  await db.account.create({ data: { pubkey, username: name } });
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
    data: { pubkey, displayName: name, payoutAddress: "tark1payout", settingsActionId: action.id },
  });
}

let seq = 0;
async function payment(merchantPubkey: string, txids: string[], description: string) {
  const id = `pay_${String(++seq).padStart(32, "1")}`;
  await db.payment.create({
    data: {
      id,
      merchantPubkey,
      nonce: "00".repeat(32),
      amount: 1000,
      fee: 10,
      feeBps: 100,
      description,
      reference: "ref-1",
      successUrl: "https://example.com/ok",
      cancelUrl: "https://example.com/cancel",
      artifact: "{}",
      disputedArtifact: "{}",
      expiresAt: new Date(Date.now() + 60_000),
      status: "released",
      txids: JSON.stringify(txids),
    },
  });
  return id;
}

const get = (query: string) =>
  route.GET(new Request(`http://localhost/api/merchant/wallet/payments${query}`));

beforeAll(async () => {
  process.env.NEXTAUTH_SECRET = "test-secret";
  ({ db } = await import("@/db"));
  route = await import("@/app/api/merchant/wallet/payments/route");
  await merchant(mine.pubkey, "Mine");
  await merchant(other.pubkey, "Other");
});

describe("GET /api/merchant/wallet/payments", () => {
  it("matches only the session merchant's payments, by exact txid", async () => {
    session = { user: { pubkey: mine.pubkey, isAdmin: false } };
    const id = await payment(mine.pubkey, [tx(1), tx(2)], "Coffee");
    await payment(other.pubkey, [tx(3)], "Not mine");

    const res = await get(`?txids=${tx(2)},${tx(3)},${tx(4)}`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      data: [
        {
          txid: tx(2),
          id,
          description: "Coffee",
          reference: "ref-1",
          status: "released",
          altered: false,
        },
      ],
    });
  });

  it("rejects a bad query (422) and no session (401)", async () => {
    session = { user: { pubkey: mine.pubkey, isAdmin: false } };
    expect((await get("")).status).toBe(422);
    expect((await get("?txids=nope")).status).toBe(422);
    session = null;
    expect((await get(`?txids=${tx(1)}`)).status).toBe(401);
  });
});
