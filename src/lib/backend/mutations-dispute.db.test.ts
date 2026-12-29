import { ArkAddress } from "@arkade-os/sdk";
import { schnorr } from "@noble/curves/secp256k1.js";
import { hex } from "@scure/base";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { currentAudience } from "@/lib/auth/audience";
import { signMessage } from "@/lib/auth/signature";
import { bodySha256Hex, canonicalSignedMessage } from "@/lib/auth/signed-envelope";
import { OPERATOR } from "@/lib/contract/fixtures";
import { verifyDisputeReason } from "@/lib/dispute-evidence";
import { FEE_SETTINGS_PATH } from "@/lib/fee-address";
import { MERCHANT_SETTINGS_PATH } from "@/lib/merchant/settings";
import { signedRequest, testKey } from "@/test/sign-request";

const OPERATOR_INFO = { ...OPERATOR, dust: 330 };
vi.mock("@/lib/ark/operator", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ark/operator")>()),
  getOperatorInfo: vi.fn(async () => OPERATOR_INFO),
}));

// The session the admin guard sees: set per test.
let session: { user: { pubkey: string; isAdmin: boolean } } | null = null;
vi.mock("next-auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next-auth")>()),
  getServerSession: vi.fn(async () => session),
}));

type Db = typeof import("@/db").db;
let db: Db;
let payments: typeof import("@/lib/backend/mutations-payments");
let settings: typeof import("@/lib/backend/mutations-settings");
let POST: typeof import("@/app/api/pay/[id]/dispute/route").POST;
let VERDICT: typeof import("@/app/api/admin/disputes/[id]/verdict/route").POST;
let adminDispute: typeof import("@/lib/backend/query-admin-disputes");

const arbiter = testKey();
const signerXOnly = hex.decode(OPERATOR.signerPubkey).slice(1);
const arkAddress = () =>
  new ArkAddress(
    signerXOnly,
    schnorr.getPublicKey(schnorr.utils.randomSecretKey()),
    "tark"
  ).encode();

beforeAll(async () => {
  process.env.ADMIN_PUBKEY = arbiter.pubkey;
  process.env.NEXTAUTH_SECRET = "test-secret";
  ({ db } = await import("@/db"));
  payments = await import("@/lib/backend/mutations-payments");
  settings = await import("@/lib/backend/mutations-settings");
  adminDispute = await import("@/lib/backend/query-admin-disputes");
  ({ POST } = await import("@/app/api/pay/[id]/dispute/route"));
  ({ POST: VERDICT } = await import("@/app/api/admin/disputes/[id]/verdict/route"));
});

beforeEach(async () => {
  await db.payment.deleteMany();
  await db.setting.deleteMany();
});

async function signedPut(key: ReturnType<typeof testKey>, path: string, body: object) {
  const text = JSON.stringify(body);
  const bodySha256 = bodySha256Hex(new TextEncoder().encode(text));
  const envelope = {
    audience: currentAudience(),
    method: "PUT",
    path,
    ts: Date.now(),
    nonce: crypto.randomUUID(),
  };
  const row = await db.signedAction.create({
    data: {
      pubkey: key.pubkey,
      ...envelope,
      ts: BigInt(envelope.ts),
      bodySha256,
      body: text,
      signature: signMessage(canonicalSignedMessage({ ...envelope, bodySha256 }), key.privateKey),
    },
  });
  return row.id;
}

/** A payment that a buyer registered for and paid (status set directly: the watcher's job). */
async function paidPayment(
  claimAt = new Date(Date.now() + 3_600_000),
  ask: { amount: number } | { price: { currency: "EUR"; value: number } } = { amount: 100_000 }
) {
  const feeBody = { feeBps: 100, feeAddress: arkAddress() };
  await settings.saveAdminSettings(feeBody, await signedPut(arbiter, FEE_SETTINGS_PATH, feeBody));
  const m = testKey();
  const body = { displayName: "Acme Coffee", payoutAddress: arkAddress() };
  await db.account.create({ data: { pubkey: m.pubkey, username: "merchant" } });
  await db.merchant.create({
    data: {
      pubkey: m.pubkey,
      displayName: body.displayName,
      payoutAddress: body.payoutAddress,
      settingsActionId: await signedPut(m, MERCHANT_SETTINGS_PATH, body),
    },
  });
  const { payment } = await payments.createPayment(m.pubkey, {
    ...ask,
    description: "Two coffees",
    successUrl: "https://shop.example/ok",
    cancelUrl: "https://shop.example/cancel",
  });
  const buyer = testKey();
  // A priced payment gets its sats here, sealed with their rate, as registration does.
  const priced = "price" in ask;
  const quote = { id: payment.id, amount: 100_000, fee: 1_000, rate: "{}" };
  const { paymentQuoteMac } = await import("@/lib/crypto/payment-seal");
  await db.payment.update({
    where: priced
      ? { id: payment.id, status: "created", currency: { not: null } }
      : { id: payment.id },
    data: {
      status: "paid",
      buyerPubkey: buyer.pubkey,
      claimAt,
      ...(priced && {
        amount: quote.amount,
        fee: quote.fee,
        rate: quote.rate,
        quoteMac: paymentQuoteMac(quote),
      }),
    },
  });
  return { id: payment.id, buyer, merchant: m };
}

let ip = 0;
const TXID = "ab".repeat(32);
function dispute(
  id: string,
  signer: { privateKey: string },
  body: unknown = { reason: "  Never arrived  ", txid: TXID }
) {
  const path = `/api/pay/${id}/dispute`;
  const req = signedRequest({ privateKey: signer.privateKey, path, body });
  req.headers.set("x-forwarded-for", `198.51.100.${++ip}`);
  return POST(req, { params: Promise.resolve({ id }) });
}

describe("POST /api/pay/[id]/dispute (storeDispute)", () => {
  it("stores the first reason (trimmed) with the signed action as evidence", async () => {
    const { id, buyer } = await paidPayment();
    const res = await dispute(id, buyer);
    expect(res.status).toBe(200);
    const row = await db.payment.findUniqueOrThrow({
      where: { id },
      include: { disputeAction: true },
    });
    expect(row.status).toBe("paid"); // only the watcher moves the status
    expect(row.disputeReason).toBe("Never arrived");
    expect(row.disputeAction?.pubkey).toBe(buyer.pubkey);
    expect(JSON.parse(row.disputeAction!.body!)).toMatchObject({ txid: TXID });
  });

  it("also accepts a payment the watcher already moved to disputed", async () => {
    const { id, buyer } = await paidPayment();
    await db.payment.update({ where: { id }, data: { status: "disputed" } });
    expect((await dispute(id, buyer)).status).toBe(200);
  });

  it("refuses a second reason (409) and keeps the first", async () => {
    const { id, buyer } = await paidPayment();
    expect((await dispute(id, buyer, { reason: "first", txid: TXID })).status).toBe(200);
    expect((await dispute(id, buyer, { reason: "second", txid: TXID })).status).toBe(409);
    expect((await db.payment.findUniqueOrThrow({ where: { id } })).disputeReason).toBe("first");
  });

  it("refuses a request signed by anyone but the buyer (401)", async () => {
    const { id, merchant } = await paidPayment();
    expect((await dispute(id, merchant)).status).toBe(401);
    expect((await db.payment.findUniqueOrThrow({ where: { id } })).disputeReason).toBeNull();
  });

  it("refuses after claimAt (409)", async () => {
    const { id, buyer } = await paidPayment(new Date(Date.now() - 1000));
    expect((await dispute(id, buyer)).status).toBe(409);
  });

  it("refuses a payment that is not paid or disputed (409)", async () => {
    const { id, buyer } = await paidPayment();
    await db.payment.update({ where: { id }, data: { status: "released" } });
    expect((await dispute(id, buyer)).status).toBe(409);
  });

  it("accepts an unpaid payment only when it has a coin (underpaid)", async () => {
    for (const status of ["awaiting_payment", "expired"] as const) {
      const { id, buyer } = await paidPayment();
      await db.payment.update({ where: { id }, data: { status } });
      expect((await dispute(id, buyer)).status).toBe(409);
      await db.payment.update({ where: { id }, data: { coinOutpoint: `${TXID}:0` } });
      expect((await dispute(id, buyer)).status).toBe(200);
    }
  });

  it("answers 422 for a bad body and 404 for an unknown payment", async () => {
    const { id, buyer } = await paidPayment();
    expect((await dispute(id, buyer, { reason: "   ", txid: TXID })).status).toBe(422);
    expect((await dispute(id, buyer, { reason: "x".repeat(2001), txid: TXID })).status).toBe(422);
    expect((await dispute(id, buyer, { reason: "ok", txid: "nope" })).status).toBe(422);
    expect((await dispute("pay_" + "0".repeat(32), buyer)).status).toBe(404);
  });

  it("shows the reason to the admin once the payment is disputed", async () => {
    const { id, buyer } = await paidPayment();
    await dispute(id, buyer);
    await db.payment.update({ where: { id }, data: { status: "disputed" } });
    const detail = await adminDispute.getAdminDispute(id);
    expect(detail?.disputeReason).toBe("Never arrived");
    expect(detail?.disputeAction?.pubkey).toBe(buyer.pubkey);
    // The arbiter's browser accepts the stored record as this buyer's reason for this payment.
    expect(verifyDisputeReason(detail?.disputeAction, buyer.pubkey, id)).toEqual({
      ok: true,
      body: { reason: "Never arrived", txid: TXID },
    });
    expect(detail?.nonce).toMatch(/^[0-9a-f]{64}$/);
  });
});

function verdict(
  id: string,
  signer: { privateKey: string; pubkey: string } = arbiter,
  body: unknown = { buyerAmount: 40_000, txid: TXID }
) {
  const path = `/api/admin/disputes/${id}/verdict`;
  const req = signedRequest({ privateKey: signer.privateKey, path, body });
  req.headers.set("x-forwarded-for", `203.0.113.${++ip}`);
  return VERDICT(req, { params: Promise.resolve({ id }) });
}

describe("POST /api/admin/disputes/[id]/verdict (storeVerdict)", () => {
  async function disputed(arbitrateBy = new Date(Date.now() + 3_600_000)) {
    const made = await paidPayment();
    await db.payment.update({
      where: { id: made.id },
      data: { status: "disputed", arbitrateBy },
    });
    session = { user: { pubkey: arbiter.pubkey, isAdmin: true } };
    return made.id;
  }

  it("stores the verdict once, with the signed action as evidence", async () => {
    const id = await disputed();
    expect((await verdict(id)).status).toBe(200);
    const row = await db.payment.findUniqueOrThrow({
      where: { id },
      include: { verdictAction: true },
    });
    expect(row.status).toBe("disputed"); // only the watcher moves the status
    expect(row.verdictAction?.pubkey).toBe(arbiter.pubkey);
    expect(JSON.parse(row.verdictAction!.body!)).toEqual({ buyerAmount: 40_000, txid: TXID });
    const detail = await adminDispute.getAdminDispute(id);
    expect(detail?.verdictAction?.pubkey).toBe(arbiter.pubkey);
  });

  it("takes a verdict on a priced payment in sats, like any other", async () => {
    const { id } = await paidPayment(undefined, { price: { currency: "EUR", value: 5_000 } });
    await db.payment.update({
      where: { id },
      data: { status: "disputed", arbitrateBy: new Date(Date.now() + 3_600_000) },
    });
    session = { user: { pubkey: arbiter.pubkey, isAdmin: true } };
    expect((await verdict(id)).status).toBe(200);
    const row = await db.payment.findUniqueOrThrow({
      where: { id },
      include: { verdictAction: true },
    });
    expect(row.currency).toBe("EUR");
    expect(JSON.parse(row.verdictAction!.body!)).toEqual({ buyerAmount: 40_000, txid: TXID });
  });

  it("refuses a second verdict (409) and keeps the first", async () => {
    const id = await disputed();
    expect((await verdict(id)).status).toBe(200);
    expect((await verdict(id, arbiter, { buyerAmount: 1, txid: TXID })).status).toBe(409);
    const row = await db.payment.findUniqueOrThrow({
      where: { id },
      include: { verdictAction: true },
    });
    expect(JSON.parse(row.verdictAction!.body!).buyerAmount).toBe(40_000);
  });

  it("refuses after arbitrateBy (409)", async () => {
    const id = await disputed(new Date(Date.now() - 1000));
    expect((await verdict(id)).status).toBe(409);
  });

  it("refuses a payment that is not disputed (409)", async () => {
    const id = await disputed();
    await db.payment.update({ where: { id }, data: { status: "paid" } });
    expect((await verdict(id)).status).toBe(409);
  });

  it("rejects a non-admin session (403) and no session (401), storing nothing", async () => {
    const id = await disputed();
    const other = testKey();
    session = { user: { pubkey: other.pubkey, isAdmin: false } };
    expect((await verdict(id, other)).status).toBe(403);
    session = null;
    expect((await verdict(id)).status).toBe(401);
    expect((await db.payment.findUniqueOrThrow({ where: { id } })).verdictActionId).toBeNull();
  });

  it("answers 422 for a bad body and 404 for an unknown payment", async () => {
    const id = await disputed();
    expect((await verdict(id, arbiter, { buyerAmount: -1, txid: TXID })).status).toBe(422);
    expect((await verdict(id, arbiter, { buyerAmount: 1.5, txid: TXID })).status).toBe(422);
    expect((await verdict(id, arbiter, { buyerAmount: 3_000_000_000, txid: TXID })).status).toBe(
      422
    );
    expect((await verdict(id, arbiter, { buyerAmount: 1, txid: "nope" })).status).toBe(422);
    expect((await verdict("pay_" + "0".repeat(32))).status).toBe(404);
  });
});
