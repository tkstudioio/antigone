import { beforeAll, describe, expect, it, vi } from "vitest";
import { deriveContract } from "@/lib/contract/derive";
import { OPERATOR, PAYMENT_PARAMS } from "@/lib/contract/fixtures";
import { paymentAccessToken } from "@/lib/crypto/payment-seal";
import { PAYMENT_ACCESS_HEADER } from "@/lib/link-pin";
import { signedRequest, testKey } from "@/test/sign-request";

// POST /api/merchant/payments/:id/refund-offer (the merchant's half of a partial refund, signer
// `session`) and the public GET /api/pay/:id/refund-offer the buyer's receipt reads.

const merchant = testKey();
const other = testKey();
const buyer = testKey();
let sessionPubkey = merchant.pubkey;
vi.mock("@/lib/auth/session", () => ({
  requireSessionRoute: async () => ({
    ok: true,
    session: { user: { pubkey: sessionPubkey, username: "m", isAdmin: false } },
  }),
  requireAdminRoute: async () => ({ ok: false, response: new Response(null, { status: 403 }) }),
}));

type Db = typeof import("@/db").db;
let db: Db;
let POST: typeof import("@/app/api/merchant/payments/[id]/refund-offer/route").POST;
let GET: typeof import("@/app/api/pay/[id]/refund-offer/route").GET;
let queries: typeof import("@/lib/backend/query-payments");
let checkout: typeof import("@/lib/backend/query-checkout");

const OFFER = { merchantShare: 60_000, psbt: "cHNidP8=", checkpoints: ["cHNidP8="] };

function call(id: string, body: unknown, { key = merchant, nonce = crypto.randomUUID() } = {}) {
  sessionPubkey = key.pubkey;
  const req = signedRequest({
    privateKey: key.privateKey,
    path: `/api/merchant/payments/${id}/refund-offer`,
    body,
    nonce,
  });
  return POST(req, { params: Promise.resolve({ id }) });
}

async function payment(
  status: "created" | "awaiting_payment" | "paid" | "disputed" | "released",
  extra: Record<string, unknown> = {}
) {
  const derived = await deriveContract(PAYMENT_PARAMS, OPERATOR);
  const id = "pay_" + crypto.randomUUID().replaceAll("-", "");
  await db.payment.create({
    data: {
      id,
      merchantPubkey: merchant.pubkey,
      nonce: "00".repeat(32),
      amount: 100_000,
      fee: 1000,
      feeBps: 100,
      description: "test",
      successUrl: "https://example.com/ok",
      cancelUrl: "https://example.com/cancel",
      artifact: "{}",
      disputedArtifact: "{}",
      expiresAt: new Date(Date.now() + 60_000),
      buyerPubkey: buyer.pubkey,
      contractLeaves: JSON.stringify(derived.leaves),
      status,
      ...extra,
    },
  });
  return id;
}

beforeAll(async () => {
  process.env.NEXTAUTH_SECRET = "test-secret";
  ({ db } = await import("@/db"));
  ({ POST } = await import("@/app/api/merchant/payments/[id]/refund-offer/route"));
  ({ GET } = await import("@/app/api/pay/[id]/refund-offer/route"));
  queries = await import("@/lib/backend/query-payments");
  checkout = await import("@/lib/backend/query-checkout");
  for (const key of [merchant, other]) {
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
    await db.account.create({ data: { pubkey: key.pubkey, username: "m" } });
    await db.merchant.create({
      data: {
        pubkey: key.pubkey,
        displayName: "m",
        payoutAddress: "tark1x",
        settingsActionId: action.id,
      },
    });
  }
});

describe("POST /api/merchant/payments/:id/refund-offer", () => {
  for (const status of ["paid", "disputed"] as const) {
    it(`stores the offer of a ${status} payment; the evidence keeps the hash, not the body`, async () => {
      const id = await payment(status);
      const nonce = crypto.randomUUID();
      const res = await call(id, OFFER, { nonce });
      expect(res.status).toBe(200);
      const row = await db.payment.findUniqueOrThrow({ where: { id } });
      expect(JSON.parse(row.merchantRefundOffer!)).toEqual(OFFER);
      const action = await db.signedAction.findUniqueOrThrow({ where: { nonce } });
      expect(action).toMatchObject({ pubkey: merchant.pubkey, body: null });
      expect(action.bodySha256).toMatch(/^[0-9a-f]{64}$/);
    });
  }

  it("stores a per-item breakdown that fits the payment's items, and refuses one that does not", async () => {
    const items = [
      { name: "Coffee", unitPrice: 40_000, quantity: 2 },
      { name: "Croissant", unitPrice: 20_000, quantity: 1 },
    ];
    const id = await payment("paid", { items: JSON.stringify(items) });
    const breakdown = [{ index: 1, amount: 20_000 }];
    expect((await call(id, { ...OFFER, items: breakdown })).status).toBe(200);
    const row = await db.payment.findUniqueOrThrow({ where: { id } });
    expect(queries.parseRefundOffer(row.merchantRefundOffer)).toEqual({
      ...OFFER,
      items: breakdown,
    });
    expect((await checkout.getCheckoutView(id))?.refundOffer).toEqual({
      merchantShare: OFFER.merchantShare,
      items: breakdown,
    });

    // More than the line's total, an unknown line, and a payment with no items at all.
    for (const bad of [[{ index: 1, amount: 20_001 }], [{ index: 2, amount: 1 }]]) {
      expect((await call(id, { ...OFFER, items: bad })).status).toBe(422);
    }
    const bare = await payment("paid");
    expect((await call(bare, { ...OFFER, items: breakdown })).status).toBe(422);
  });

  it("takes a priced payment's breakdown in cents only, and never a mixed list", async () => {
    const items = [
      { name: "Coffee", unitPrice: 1_000, quantity: 2 },
      { name: "Cake", unitPrice: 3_000, quantity: 1 },
    ];
    const id = await payment("paid", {
      items: JSON.stringify(items),
      currency: "EUR",
      priceValue: 5_000,
      rate: "r",
      quoteMac: "00",
    });
    for (const bad of [
      [{ index: 0, amount: 1_000 }],
      [
        { index: 0, value: 1_000 },
        { index: 1, amount: 1_000 },
      ],
      [{ index: 0, value: 2_001 }],
    ]) {
      expect((await call(id, { ...OFFER, items: bad })).status).toBe(422);
    }
    expect((await db.payment.findUniqueOrThrow({ where: { id } })).merchantRefundOffer).toBeNull();
    const breakdown = [{ index: 0, value: 2_000 }];
    expect((await call(id, { ...OFFER, items: breakdown })).status).toBe(200);
    const row = await db.payment.findUniqueOrThrow({ where: { id } });
    expect(queries.parseRefundOffer(row.merchantRefundOffer)?.items).toEqual(breakdown);

    // A sats payment takes no cents.
    const sats = await payment("paid", { items: JSON.stringify(items) });
    expect((await call(sats, { ...OFFER, items: breakdown })).status).toBe(422);
  });

  it("a new offer replaces the previous one", async () => {
    const id = await payment("paid");
    expect((await call(id, OFFER)).status).toBe(200);
    expect((await call(id, { ...OFFER, merchantShare: 70_000 })).status).toBe(200);
    const row = await db.payment.findUniqueOrThrow({ where: { id } });
    expect(JSON.parse(row.merchantRefundOffer!).merchantShare).toBe(70_000);
  });

  it("answers 404 for an unknown payment and for another merchant's", async () => {
    const id = await payment("paid");
    expect((await call("pay_" + "0".repeat(32), OFFER)).status).toBe(404);
    expect((await call(id, OFFER, { key: other })).status).toBe(404);
    expect((await db.payment.findUniqueOrThrow({ where: { id } })).merchantRefundOffer).toBeNull();
  });

  it("answers 409 unless the payment is paid or disputed", async () => {
    for (const status of ["awaiting_payment", "released"] as const) {
      const id = await payment(status);
      expect((await call(id, OFFER)).status).toBe(409);
      expect(
        (await db.payment.findUniqueOrThrow({ where: { id } })).merchantRefundOffer
      ).toBeNull();
    }
  });

  it("answers 409 for a contract created before partial refunds (no leaf), and with no buyer", async () => {
    const derived = await deriveContract(PAYMENT_PARAMS, OPERATOR);
    const open = Object.fromEntries(
      Object.entries(derived.leaves.open).filter(([name]) => name !== "partialRefund")
    );
    const old = await payment("paid", {
      contractLeaves: JSON.stringify({ open, disputed: derived.leaves.disputed }),
    });
    expect((await call(old, OFFER)).status).toBe(409);
    const noBuyer = await payment("paid", { buyerPubkey: null });
    expect((await call(noBuyer, OFFER)).status).toBe(409);
  });

  it("answers 422 for a body that is not an offer", async () => {
    const id = await payment("paid");
    for (const body of [
      { ...OFFER, checkpoints: [] },
      { ...OFFER, psbt: "not base64!" },
      { ...OFFER, merchantShare: -1 },
      { ...OFFER, merchantShare: 1.5 },
      { psbt: OFFER.psbt, checkpoints: OFFER.checkpoints },
    ]) {
      expect((await call(id, body)).status).toBe(422);
    }
    expect((await db.payment.findUniqueOrThrow({ where: { id } })).merchantRefundOffer).toBeNull();
  });

  it("answers 413 over the body cap, before anything is stored", async () => {
    const id = await payment("paid");
    const nonce = crypto.randomUUID();
    const big = { ...OFFER, psbt: "A".repeat(49 * 1024) };
    expect((await call(id, big, { nonce })).status).toBe(413);
    expect(await db.signedAction.count({ where: { nonce } })).toBe(0);
  });
});

describe("the offer as the buyer and the merchant see it", () => {
  const get = (id: string) =>
    GET(
      new Request("http://localhost", {
        headers: { [PAYMENT_ACCESS_HEADER]: paymentAccessToken(id) },
      }),
      { params: Promise.resolve({ id }) }
    );

  it("GET /api/pay/:id/refund-offer serves the offer while the payment is paid or disputed", async () => {
    const id = await payment("paid", { merchantRefundOffer: JSON.stringify(OFFER) });
    const res = await get(id);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ...OFFER, items: [] });
    await db.payment.update({ where: { id }, data: { status: "disputed" } });
    expect((await get(id)).status).toBe(200);
    // Settled (the watcher also clears the column): never served.
    await db.payment.update({ where: { id }, data: { status: "released" } });
    expect((await get(id)).status).toBe(404);
  });

  it("404s without an offer, for an unknown payment and for a malformed stored value", async () => {
    expect((await get(await payment("paid"))).status).toBe(404);
    expect((await get("pay_" + "1".repeat(32))).status).toBe(404);
    expect((await get("not-a-payment")).status).toBe(404);
    const junk = await payment("paid", { merchantRefundOffer: "{not json" });
    expect((await get(junk)).status).toBe(404);
  });

  it("the public view and the merchant detail show the share but never the signatures", async () => {
    const id = await payment("paid", { merchantRefundOffer: JSON.stringify(OFFER) });
    const view = await checkout.getCheckoutView(id);
    expect(view?.refundOffer).toEqual({ merchantShare: 60_000, items: [] });
    expect(JSON.stringify(view)).not.toContain(OFFER.psbt);
    const detail = await queries.getMerchantPaymentDetail(merchant.pubkey, id);
    expect(detail).toMatchObject({
      refundOffer: { merchantShare: 60_000 },
      partialRefundSupported: true,
      refundedAmount: null,
    });
    expect(JSON.stringify(detail)).not.toContain(OFFER.psbt);
    const none = await payment("paid");
    expect((await checkout.getCheckoutView(none))?.refundOffer).toBeNull();
  });

  it("flags a payment whose contract predates the function as unsupported", async () => {
    const id = await payment("paid", {
      contractLeaves: JSON.stringify({ open: {}, disputed: {} }),
    });
    expect(
      (await queries.getMerchantPaymentDetail(merchant.pubkey, id))?.partialRefundSupported
    ).toBe(false);
  });
});
