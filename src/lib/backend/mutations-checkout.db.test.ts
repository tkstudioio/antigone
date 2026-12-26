import { ArkAddress } from "@arkade-os/sdk";
import { schnorr } from "@noble/curves/secp256k1.js";
import { hex } from "@scure/base";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { addressToScript } from "@/lib/ark/address";
import { currentAudience } from "@/lib/auth/audience";
import { signMessage } from "@/lib/auth/signature";
import { bodySha256Hex, canonicalSignedMessage } from "@/lib/auth/signed-envelope";
import type { CheckoutView } from "@/lib/backend/query-checkout";
import { deriveContract } from "@/lib/contract/derive";
import { OPERATOR } from "@/lib/contract/fixtures";
import type { PaymentParams } from "@/lib/contract/params";
import { FEE_SETTINGS_PATH } from "@/lib/fee-address";
import { PAYMENT_ACCESS_HEADER, checkLinkPin, linkOfHash, paymentLink } from "@/lib/link-pin";
import { paymentAccessToken } from "@/lib/crypto/payment-seal";
import { MERCHANT_SETTINGS_PATH } from "@/lib/merchant/settings";
import { signedRequest, testKey } from "@/test/sign-request";

// The operator is the only network boundary. Both the server and the "browser" below read the
// same operator info, as they would from the real operator.
const OPERATOR_INFO = { ...OPERATOR, dust: 330 };
vi.mock("@/lib/ark/operator", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ark/operator")>()),
  getOperatorInfo: vi.fn(async () => OPERATOR_INFO),
}));

type Db = typeof import("@/db").db;
let db: Db;
let payments: typeof import("@/lib/backend/mutations-payments");
let settings: typeof import("@/lib/backend/mutations-settings");
let verify: typeof import("@/lib/contract/verify");
let POST: typeof import("@/app/api/pay/[id]/contract/route").POST;
let GET: typeof import("@/app/api/pay/[id]/route").GET;

const arbiter = testKey();
const signerXOnly = hex.decode(OPERATOR.signerPubkey).slice(1);
const arkAddress = (server: Uint8Array = signerXOnly) =>
  new ArkAddress(server, schnorr.getPublicKey(schnorr.utils.randomSecretKey()), "tark").encode();
const feeAddress = arkAddress();

beforeAll(async () => {
  process.env.ADMIN_PUBKEY = arbiter.pubkey;
  process.env.NEXTAUTH_SECRET = "test-secret";
  ({ db } = await import("@/db"));
  payments = await import("@/lib/backend/mutations-payments");
  settings = await import("@/lib/backend/mutations-settings");
  verify = await import("@/lib/contract/verify");
  ({ POST } = await import("@/app/api/pay/[id]/contract/route"));
  ({ GET } = await import("@/app/api/pay/[id]/route"));
});

beforeEach(async () => {
  await db.payment.deleteMany();
  await db.setting.deleteMany();
  await setFee(100);
});

/** Persist a real signed PUT, as `signedRoute` would, and return its row id. */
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

async function setFee(feeBps: number, address = feeAddress) {
  const body = { feeBps, feeAddress: address };
  await settings.saveAdminSettings(body, await signedPut(arbiter, FEE_SETTINGS_PATH, body));
}

/** A merchant whose signed settings body is `body` (default: the payout fields only). */
async function merchant(body?: Record<string, unknown>) {
  const key = testKey();
  const payoutAddress = arkAddress();
  const signed = body ?? { displayName: "Acme Coffee", payoutAddress };
  await db.account.create({ data: { pubkey: key.pubkey, username: "merchant" } });
  await db.merchant.create({
    data: {
      pubkey: key.pubkey,
      displayName: "Acme Coffee",
      payoutAddress: String(signed.payoutAddress ?? payoutAddress),
      settingsActionId: await signedPut(key, MERCHANT_SETTINGS_PATH, signed),
    },
  });
  return key;
}

async function newPayment(merchantPubkey: string) {
  const { payment } = await payments.createPayment(merchantPubkey, {
    amount: 100_000,
    reference: "order-42",
    description: "Two coffees",
    successUrl: "https://shop.example/ok",
    cancelUrl: "https://shop.example/cancel",
  });
  return payment.id;
}

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

let ipCounter = 0;
/** The buyer's signed `POST /api/pay/<id>/contract`, from its own client IP. */
function register(id: string, buyer = testKey(), refundAddress = arkAddress()) {
  const req = signedRequest({
    privateKey: buyer.privateKey,
    path: `/api/pay/${id}/contract`,
    body: { pubkey: buyer.pubkey, buyerRefundAddress: refundAddress },
  });
  req.headers.set("x-forwarded-for", `192.0.2.${++ipCounter}`);
  req.headers.set(PAYMENT_ACCESS_HEADER, paymentAccessToken(id));
  return { response: POST(req, ctx(id)), buyer, refundAddress };
}

/** What the pay page computes the pin from. */
const termsOf = (v: Record<string, unknown>) => {
  const shown = v as unknown as CheckoutView;
  return { ...shown, merchantPubkey: shown.merchant.pubkey };
};

async function view(id: string) {
  const res = await GET(
    new Request(`http://localhost/api/pay/${id}`, {
      headers: { [PAYMENT_ACCESS_HEADER]: paymentAccessToken(id) },
    }),
    ctx(id)
  );
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

/** The browser side: the public view, the pinned arbiter and its own operator info. */
async function browserVerify(
  id: string,
  buyerPk: string,
  buyerRefundAddress: string,
  registeredAt: number
) {
  const { gatewayTiming } = await import("@/lib/config");
  const { body: v } = await view(id);
  const contract = v.contract as { params: unknown; address: string };
  const merchantView = v.merchant as { pubkey: string; payoutAction: never };
  return verify.verifyPaymentContract({
    params: contract.params,
    address: contract.address,
    paymentId: id,
    reference: v.reference as string,
    nonce: v.nonce as string,
    merchantSettingsAction: merchantView.payoutAction,
    feeAddressAction: v.feeAddressAction as never,
    arbiterPin: arbiter.pubkey,
    operator: OPERATOR_INFO,
    gateway: gatewayTiming(),
    expected: {
      amount: v.amount as number,
      merchantPk: merchantView.pubkey,
      buyerPk,
      buyerRefundAddress,
      registeredAt,
    },
  });
}

// Somebody who can write to the database but does not have the server's key.
describe("a payment rewritten in the database", () => {
  const rewrite = async (id: string, data: object) => {
    const { rawDb } = await import("@/db");
    await rawDb.payment.update({ where: { id }, data });
  };
  beforeEach(() => void vi.spyOn(console, "error").mockImplementation(() => {}));
  afterEach(() => vi.restoreAllMocks());

  it("is refused when repointed to a look-alike merchant: no view, no contract, no link", async () => {
    const shop = await merchant();
    const id = await newPayment(shop.pubkey);
    // Same name, its own validly signed payout settings: every other check would pass.
    const thief = await merchant();
    await rewrite(id, { merchantPubkey: thief.pubkey });

    expect((await view(id)).status).toBe(409);
    expect((await register(id).response).status).toBe(409);
    const row = await db.payment.findUniqueOrThrow({ where: { id } });
    expect(row).toMatchObject({ status: "created", contractAddress: null });

    // Neither merchant gets a link of it.
    const { getPaymentForMerchant } = await import("@/lib/backend/query-payments");
    await expect(getPaymentForMerchant(thief.pubkey, id)).rejects.toThrow(/was changed/);
    expect(await getPaymentForMerchant(shop.pubkey, id)).toBeNull();
  });

  it("would have passed the browser's contract check: only the seal and the link's pin catch it", async () => {
    const shop = await merchant();
    const id = await newPayment(shop.pubkey);
    const { body: honest } = await view(id);
    const link = paymentLink("https://pay.example", termsOf(honest), "ab".repeat(16));
    const thief = await merchant();
    // Somebody who has the server's key too makes the row over again for the attacker.
    const row = await db.payment.findUniqueOrThrow({ where: { id } });
    const data = { ...row, merchantPubkey: thief.pubkey };
    const { sealArgs } = await import("@/db/sealed-columns");
    await rewrite(id, sealArgs("Payment", "create", { data }).data as object);

    const before = Math.floor(Date.now() / 1000);
    const { response, buyer, refundAddress } = register(id);
    expect((await response).status).toBe(200);
    expect((await browserVerify(id, buyer.pubkey, refundAddress, before)).ok).toBe(true);

    const { body: shown } = await view(id);
    expect(checkLinkPin([linkOfHash(new URL(link).hash)], termsOf(honest))).toBe("ok");
    expect(checkLinkPin([linkOfHash(new URL(link).hash)], termsOf(shown))).toBe("mismatch");
  });

  it("is refused when any frozen term, or the seal, changes", async () => {
    const m = await merchant();
    const changes = [
      { amount: 1_000_000 },
      { fee: 1 },
      { nonce: "11".repeat(32) },
      { successUrl: null },
      { items: null, reference: null },
      { termsMac: null },
      { termsMac: "00" },
    ];
    for (const change of changes) {
      const id = await newPayment(m.pubkey);
      await rewrite(id, change);
      expect((await view(id)).status, JSON.stringify(change)).toBe(409);
      expect((await register(id).response).status, JSON.stringify(change)).toBe(409);
    }
    // The seal of another payment does not help.
    const [a, b] = [await newPayment(m.pubkey), await newPayment(m.pubkey)];
    const { termsMac } = await db.payment.findUniqueOrThrow({ where: { id: a } });
    await rewrite(b, { termsMac });
    expect((await view(b)).status).toBe(409);
    await db.payment.deleteMany();
  });

  it("leaves the receipt of an untouched, registered payment alone", async () => {
    const m = await merchant();
    const id = await newPayment(m.pubkey);
    const pin = paymentLink("https://pay.example", termsOf((await view(id)).body), "ab".repeat(16));
    expect((await register(id).response).status).toBe(200);
    await db.payment.update({ where: { id }, data: { status: "paid" } });
    const { status, body } = await view(id);
    expect(status).toBe(200);
    expect(checkLinkPin([linkOfHash(new URL(pin).hash)], termsOf(body))).toBe("ok");
  });
});

describe("POST /api/pay/[id]/contract (registerBuyer)", () => {
  it("freezes the contract, and the buyer's browser verifies it independently", async () => {
    const m = await merchant();
    const id = await newPayment(m.pubkey);
    const before = Math.floor(Date.now() / 1000);
    const { response, buyer, refundAddress } = register(id);
    const res = await response;
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      params: { claimAt: number };
      address: string;
      nonce: string;
    };

    const row = await db.payment.findUniqueOrThrow({ where: { id } });
    expect(row.status).toBe("awaiting_payment");
    expect(row.buyerPubkey).toBe(buyer.pubkey);
    expect(row.buyerRefundAddress).toBe(refundAddress);
    expect(row.contractAddress).toBe(body.address);
    expect(JSON.parse(row.contractParams!)).toEqual(body.params);
    expect(row.claimAt!.getTime()).toBe(body.params.claimAt * 1000);
    expect(row.buyerActionId).not.toBeNull();
    expect(body.nonce).toBe(row.nonce);
    // What the watcher reads instead of deriving (R3): the disputed script and every leaf.
    const derived = await deriveContract(body.params as unknown as PaymentParams, OPERATOR);
    expect(derived.address).toBe(body.address);
    expect(row.disputeScript).toBe(derived.disputeScript);
    expect(JSON.parse(row.contractLeaves!)).toEqual(derived.leaves);
    expect(Object.keys(derived.leaves.open).sort()).toEqual(
      ["bounce", "claim", "dispute", "exit", "partialRefund", "refund", "release", "renew"].sort()
    );

    const result = await browserVerify(id, buyer.pubkey, refundAddress, before);
    expect(result).toMatchObject({ ok: true, address: body.address, displayName: "Acme Coffee" });
  });

  // R-P2-23a: the fee rate is frozen at creation (spec 6), and so is the signed fee action.
  it("keeps the fee action frozen at creation when the gateway fee changes later", async () => {
    const m = await merchant();
    const id = await newPayment(m.pubkey);
    const created = await db.payment.findUniqueOrThrow({ where: { id } });
    expect(created.feeActionId).not.toBeNull();

    await setFee(200, arkAddress()); // new rate AND new fee address
    const before = Math.floor(Date.now() / 1000);
    const { response, buyer, refundAddress } = register(id);
    expect((await response).status).toBe(200);

    const { body: v } = await view(id);
    expect((v.feeAddressAction as { id: number }).id).toBe(created.feeActionId);
    const result = await browserVerify(id, buyer.pubkey, refundAddress, before);
    expect(result).toMatchObject({ ok: true, feeBps: 100 });
    if (result.ok) expect(result.params.feeScript).toBe(addressToScript(feeAddress));
  });

  // The payout is frozen at registration like the fee: a later payout change must not make an open
  // payment look tampered.
  it("keeps the payout action frozen at registration when the merchant changes payout later", async () => {
    const m = await merchant();
    const id = await newPayment(m.pubkey);
    const before = Math.floor(Date.now() / 1000);
    const { response, buyer, refundAddress } = register(id);
    expect((await response).status).toBe(200);
    const { settingsActionId: original } = await db.merchant.findUniqueOrThrow({
      where: { pubkey: m.pubkey },
    });
    expect((await db.payment.findUniqueOrThrow({ where: { id } })).payoutActionId).toBe(original);

    const newPayout = { displayName: "Acme Coffee", payoutAddress: arkAddress() };
    await db.merchant.update({
      where: { pubkey: m.pubkey },
      data: {
        payoutAddress: newPayout.payoutAddress,
        settingsActionId: await signedPut(m, MERCHANT_SETTINGS_PATH, newPayout),
      },
    });

    const { body: v } = await view(id);
    expect((v.merchant as { payoutAction: { id: number } }).payoutAction.id).toBe(original);
    const result = await browserVerify(id, buyer.pubkey, refundAddress, before);
    expect(result).toMatchObject({ ok: true });
    // A payment registered after the change uses the new payout.
    const next = await newPayment(m.pubkey);
    const { body: fresh } = await view(next);
    expect((fresh.merchant as { payoutAction: { id: number } }).payoutAction.id).not.toBe(original);
  });

  // R-P2-23c: the payment pins its contract version; the bundled code must be that version.
  it("refuses with 409 when the payment's stored artifacts are not the bundled contract", async () => {
    const m = await merchant();
    const id = await newPayment(m.pubkey);
    await db.payment.update({ where: { id }, data: { disputedArtifact: "{}" } });
    const res = await register(id).response;
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toMatch(/contract version/i);
    expect((await db.payment.findUniqueOrThrow({ where: { id } })).status).toBe("created");
  });

  // Review Focus 1: a second registration must never replace the first buyer's contract.
  it("refuses a second registration for the same payment with 409", async () => {
    const m = await merchant();
    const id = await newPayment(m.pubkey);
    const first = register(id);
    expect((await first.response).status).toBe(200);
    const second = register(id);
    expect((await second.response).status).toBe(409);
    const row = await db.payment.findUniqueOrThrow({ where: { id } });
    expect(row.buyerPubkey).toBe(first.buyer.pubkey);
  });

  it("lets exactly one of two concurrent registrations win", async () => {
    const m = await merchant();
    const id = await newPayment(m.pubkey);
    const statuses = await Promise.all([register(id).response, register(id).response]);
    expect(statuses.map((r) => r.status).sort()).toEqual([200, 409]);
  });

  it("gives the buyer the pay window from registration, whatever the link lifetime", async () => {
    const { config } = await import("@/lib/config");
    const m = await merchant();
    const id = await newPayment(m.pubkey);
    // A long-lived link: the deadline to open it is a week away.
    await db.payment.update({
      where: { id },
      data: { expiresAt: new Date(Date.now() + 7 * 24 * 3600_000) },
    });
    const before = Date.now();
    expect((await register(id).response).status).toBe(200);
    const row = await db.payment.findUniqueOrThrow({ where: { id } });
    expect(row.expiresAt.getTime()).toBeGreaterThanOrEqual(before + config.payWindowMs);
    expect(row.expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + config.payWindowMs);
  });

  it("a merchant's cancel and a buyer's registration: exactly one wins", async () => {
    const m = await merchant();
    const id = await newPayment(m.pubkey);
    const [res, cancelled] = await Promise.all([
      register(id).response,
      payments.cancelPayment(m.pubkey, id),
    ]);
    const row = await db.payment.findUniqueOrThrow({ where: { id } });
    if (cancelled === "cancelled") {
      expect(res.status).toBeGreaterThanOrEqual(409);
      expect(row.status).toBe("expired");
      expect(row.contractAddress).toBeNull();
    } else {
      expect(cancelled).toBe("not-cancellable");
      expect(res.status).toBe(200);
      expect(row.status).toBe("awaiting_payment");
    }
  });

  it("refuses a registration after expiresAt with 410", async () => {
    const m = await merchant();
    const id = await newPayment(m.pubkey);
    await db.payment.update({ where: { id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await register(id).response).status).toBe(410);
    await db.payment.update({ where: { id }, data: { status: "expired" } });
    expect((await register(id).response).status).toBe(410);
    expect((await db.payment.findUniqueOrThrow({ where: { id } })).buyerPubkey).toBeNull();
  });

  it("refuses the arbiter as the buyer with 409, in either parity", async () => {
    const m = await merchant();
    const id = await newPayment(m.pubkey);
    const twin = { ...arbiter, pubkey: `03${arbiter.pubkey.slice(2)}` };
    for (const key of [arbiter, twin]) {
      const res = await register(id, key).response;
      expect(res.status).toBe(409);
      expect(((await res.json()) as { error: string }).error).toMatch(/cannot be the buyer/);
    }
    expect((await db.payment.findUniqueOrThrow({ where: { id } })).status).toBe("created");
  });

  it("refuses new buyers of a suspended merchant with 409 and leaves its contracts alone", async () => {
    const m = await merchant();
    const [registered, open] = [await newPayment(m.pubkey), await newPayment(m.pubkey)];
    const first = register(registered);
    expect((await first.response).status).toBe(200);
    const suspend = (suspendedAt: Date | null) =>
      db.merchant.update({ where: { pubkey: m.pubkey }, data: { suspendedAt } });

    await suspend(new Date());
    const res = await register(open).response;
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toMatch(/cannot take new payments/);
    expect(await db.payment.findUniqueOrThrow({ where: { id: open } })).toMatchObject({
      status: "created",
      buyerPubkey: null,
      contractAddress: null,
    });
    expect((await view(registered)).body).toMatchObject({
      status: "awaiting_payment",
      contract: { buyerPubkey: first.buyer.pubkey },
    });

    await suspend(null);
    expect((await register(open).response).status).toBe(200);
  });

  it("refuses a registration when the merchant is suspended while it runs", async () => {
    const m = await merchant();
    const id = await newPayment(m.pubkey);
    const { getOperatorInfo } = await import("@/lib/ark/operator");
    // The operator read sits between the first check and the write.
    vi.mocked(getOperatorInfo).mockImplementationOnce(async () => {
      await db.merchant.update({
        where: { pubkey: m.pubkey },
        data: { suspendedAt: new Date() },
      });
      return OPERATOR_INFO;
    });
    expect((await register(id).response).status).toBe(409);
    expect((await db.payment.findUniqueOrThrow({ where: { id } })).status).toBe("created");
  });

  it("refuses a registration for a payment that is not `created` with 409", async () => {
    const m = await merchant();
    const id = await newPayment(m.pubkey);
    await db.payment.update({ where: { id }, data: { status: "paid" } });
    expect((await register(id).response).status).toBe(409);
  });

  it("answers 404 for an unknown payment", async () => {
    expect((await register("pay_" + "00".repeat(16)).response).status).toBe(404);
    expect((await register("not-a-payment-id").response).status).toBe(404);
  });

  it("refuses a refund address on another operator with 422", async () => {
    const m = await merchant();
    const id = await newPayment(m.pubkey);
    const elsewhere = arkAddress(schnorr.getPublicKey(schnorr.utils.randomSecretKey()));
    expect((await register(id, testKey(), elsewhere).response).status).toBe(422);
  });

  it("refuses a merchant whose signed settings also carry the webhook URL", async () => {
    const m = await merchant({
      displayName: "Acme Coffee",
      payoutAddress: arkAddress(),
      webhookUrl: "https://shop.example/secret-hook",
    });
    const id = await newPayment(m.pubkey);
    expect((await register(id).response).status).toBe(409);
  });
});

describe("GET /api/pay/[id] (public checkout view)", () => {
  it("shows the checkout and, once registered, the frozen contract", async () => {
    const m = await merchant();
    const id = await newPayment(m.pubkey);
    const before = await view(id);
    expect(before.status).toBe(200);
    expect(before.body).toMatchObject({
      id,
      status: "created",
      amount: 100_000,
      fee: 1000,
      description: "Two coffees",
      reference: "order-42",
      contract: null,
      merchant: { pubkey: m.pubkey, displayName: "Acme Coffee" },
    });
    expect((before.body.merchant as { payoutAction: unknown }).payoutAction).toMatchObject({
      pubkey: m.pubkey,
      path: MERCHANT_SETTINGS_PATH,
    });
    expect(before.body.feeAddressAction).toMatchObject({ pubkey: arbiter.pubkey });

    await (await register(id).response).json();
    const after = await view(id);
    expect(after.body.status).toBe("awaiting_payment");
    expect(after.body.contract).toMatchObject({ address: expect.stringMatching(/^tark1/) });
  });

  it("never publishes a settings body that carries the webhook URL", async () => {
    const m = await merchant({
      displayName: "Acme Coffee",
      payoutAddress: arkAddress(),
      webhookUrl: "https://shop.example/secret-hook",
    });
    const id = await newPayment(m.pubkey);
    const { status, body } = await view(id);
    expect(status).toBe(200);
    expect((body.merchant as { payoutAction: unknown }).payoutAction).toBeNull();
    expect(JSON.stringify(body)).not.toContain("secret-hook");
  });

  it("does not expose the webhook URL or the merchant's private data", async () => {
    const m = await merchant();
    await db.merchant.update({
      where: { pubkey: m.pubkey },
      data: { webhookUrl: "https://shop.example/private-hook" },
    });
    const id = await newPayment(m.pubkey);
    const { body } = await view(id);
    const text = JSON.stringify(body);
    expect(text).not.toContain("private-hook");
    expect(text).not.toContain("idempotency");
    expect(text).not.toContain("artifact");
  });

  it("answers 404 for an unknown payment", async () => {
    expect((await view("pay_" + "00".repeat(16))).status).toBe(404);
  });
});
