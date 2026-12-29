import { beforeAll, describe, expect, it, vi } from "vitest";
import type { PaymentStatus } from "@/lib/payment-status";
import { testKey } from "@/test/sign-request";

// The session the guards see: set per test.
let session: { user: { pubkey: string; isAdmin: boolean } } | null = null;
vi.mock("next-auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next-auth")>()),
  getServerSession: vi.fn(async () => session),
}));

type Db = typeof import("@/db").db;
let db: Db;
let list: typeof import("@/app/api/admin/disputes/route");
let detail: typeof import("@/app/api/admin/disputes/[id]/route");
let transition: typeof import("@/lib/backend/mutations-sync").transition;

const admin = testKey();
const asAdmin = () => (session = { user: { pubkey: admin.pubkey, isAdmin: true } });

async function merchant(name: string) {
  const { pubkey } = testKey();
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
  return pubkey;
}

let seq = 0;
async function payment(
  merchantPubkey: string,
  status: PaymentStatus,
  arbitrateByMin: number,
  flags: string | null = null,
  priced: { currency?: "USD"; priceValue?: number; rate?: string; quoteMac?: string } = {}
) {
  const id = `pay_${String(++seq).padStart(32, "0")}`;
  await db.payment.create({
    data: {
      id,
      merchantPubkey,
      nonce: "00".repeat(32),
      amount: 1000,
      fee: 330,
      ...priced,
      feeBps: 100,
      description: "test",
      successUrl: "https://example.com/ok",
      cancelUrl: "https://example.com/cancel",
      artifact: "{}",
      disputedArtifact: "{}",
      expiresAt: new Date(Date.now() + 60_000),
      status,
      flags,
      paidAmount: BigInt(1000),
      coinOutpoint: `${"ab".repeat(32)}:0`,
      arbitrateBy: new Date(Date.now() + arbitrateByMin * 60_000),
    },
  });
  return id;
}

const get = async (query = "") =>
  (await list.GET(new Request(`http://localhost/api/admin/disputes${query}`))).json();
const getDetail = (id: string) =>
  detail.GET(new Request("http://localhost"), { params: Promise.resolve({ id }) });

beforeAll(async () => {
  process.env.NEXTAUTH_SECRET = "test-secret";
  ({ db } = await import("@/db"));
  list = await import("@/app/api/admin/disputes/route");
  detail = await import("@/app/api/admin/disputes/[id]/route");
  ({ transition } = await import("@/lib/backend/mutations-sync"));
});

describe("admin disputes", () => {
  it("lists only disputed payments by arbitrateBy; attention lists swept and unrolled ones", async () => {
    asAdmin();
    const m = await merchant("Shop");
    const late = await payment(m, "disputed", 300);
    const soon = await payment(m, "disputed", 10);
    const plain = await payment(m, "paid", 5);
    const swept = await payment(m, "paid", 1, "swept");
    const unrolled = await payment(m, "paid", 2, "extra_coin,unrolled");

    const ids = (json: { data: { id: string }[] }) => json.data.map((r) => r.id);
    const def = await get();
    expect(ids(def).filter((id) => [late, soon, plain, swept].includes(id))).toEqual([soon, late]);
    expect(def.data[0]).toMatchObject({ merchantName: "Shop", amount: 1000, fee: 330, flag: null });

    const attention = await get("?filter=attention");
    expect(ids(attention)).toContain(swept);
    expect(ids(attention)).not.toContain(plain);
    expect(ids(attention)).not.toContain(soon);
    expect(attention.data.find((r: { id: string }) => r.id === swept).flag).toBe("swept");
    expect(attention.data.find((r: { id: string }) => r.id === unrolled).flag).toBe("unrolled");
  });

  it("detail: 404 for an unknown or unflagged non-disputed payment, 200 otherwise", async () => {
    asAdmin();
    const m = await merchant("Shop");
    const plain = await payment(m, "paid", 5);
    const disputed = await payment(m, "disputed", 5);
    expect((await getDetail("pay_unknown")).status).toBe(404);
    expect((await getDetail(plain)).status).toBe(404);
    const res = await getDetail(disputed);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      id: disputed,
      disputeReason: null,
      disputeAction: null,
      coinValue: 1000,
    });
  });

  it.each(["resolved", "refunded"] as const)(
    "detail: a dispute stays open to the arbiter once %s, but leaves the list and its count",
    async (end) => {
      asAdmin();
      const id = await payment(await merchant("Shop"), "paid", 5);
      expect(await transition(id, "paid", "disputed")).toBe(true);
      const before = (await get()).total;
      expect(await transition(id, "disputed", end)).toBe(true);

      const res = await getDetail(id);
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ id, status: end });
      const open = await get();
      expect(open.total).toBe(before - 1);
      expect(open.data.map((r: { id: string }) => r.id)).not.toContain(id);
    }
  );

  it("detail: 404 for a payment that ended without a dispute, whatever the buyer wrote", async () => {
    asAdmin();
    const m = await merchant("Shop");
    for (const end of ["released", "refunded"] as const) {
      const id = await payment(m, "paid", 5);
      // A reason alone is the buyer's word: the watcher never saw this payment disputed.
      await db.payment.update({
        where: { id, merchantPubkey: m },
        data: { disputeReason: "Never arrived" },
      });
      expect(await transition(id, "paid", end)).toBe(true);
      expect((await getDetail(id)).status).toBe(404);
    }
  });

  it("detail answers the price and the rate of a priced payment, and nulls for a sats one", async () => {
    asAdmin();
    const m = await merchant("Shop");
    const sats = await payment(m, "disputed", 5);
    const rate = {
      fixedAt: 1,
      quotes: [
        {
          symbol: "BTC/USD",
          price: "100000000000000000000000",
          timestamp: 1,
          nonce: "1",
          expiry: 2,
          signature: "ab".repeat(64),
        },
      ],
    };
    const priced = await payment(m, "disputed", 5, null, {
      currency: "USD",
      priceValue: 100,
      rate: JSON.stringify(rate),
      // The arbiter's page checks no seal: its browser verifies the rate.
      quoteMac: "00",
    });

    expect(await (await getDetail(priced)).json()).toMatchObject({
      amount: 1000,
      price: { currency: "USD", value: 100 },
      rate,
    });
    expect(await (await getDetail(sats)).json()).toMatchObject({ price: null, rate: null });
  });

  it("rejects a non-admin session (403) and no session (401)", async () => {
    session = { user: { pubkey: testKey().pubkey, isAdmin: false } };
    expect((await list.GET(new Request("http://localhost/api/admin/disputes"))).status).toBe(403);
    expect((await getDetail("pay_x")).status).toBe(403);
    session = null;
    expect((await list.GET(new Request("http://localhost/api/admin/disputes"))).status).toBe(401);
  });
});
