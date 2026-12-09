import { hex } from "@scure/base";
import { beforeAll, describe, expect, it } from "vitest";
import { deriveContract } from "@/lib/contract/derive";
import { OPERATOR, PAYMENT_PARAMS } from "@/lib/contract/fixtures";
import type { PaymentParams } from "@/lib/contract/params";
import { computePaymentRef } from "@/lib/contract/payment-ref";
import { signWebhook, verifyPaymentEvent, verifyWebhookSignature } from "./sign";

const SECRET = "whsec_test_secret";

describe("signWebhook", () => {
  it("matches the fixed vector t=<unix>,v1=hex(HMAC-SHA256(secret, `${t}.${body}`))", () => {
    expect(signWebhook(SECRET, '{"id":"evt_1"}', 1_700_000_000)).toBe(
      "t=1700000000,v1=248a374f50f943a28b0f6ab50faf9a7e7e29b710fa26df9fb1618b9bf8ea9c9a"
    );
  });
});

describe("verifyWebhookSignature", () => {
  const body = '{"id":"evt_1"}';
  const t = 1_700_000_000;
  const now = new Date(t * 1000);

  it("accepts the signature of the exact body within the tolerance", () => {
    expect(() =>
      verifyWebhookSignature(body, signWebhook(SECRET, body, t), SECRET, 300, now)
    ).not.toThrow();
    const late = new Date((t + 300) * 1000);
    expect(() =>
      verifyWebhookSignature(body, signWebhook(SECRET, body, t), SECRET, 300, late)
    ).not.toThrow();
  });

  it("rejects a stale or future timestamp", () => {
    const header = signWebhook(SECRET, body, t);
    expect(() =>
      verifyWebhookSignature(body, header, SECRET, 300, new Date((t + 301) * 1000))
    ).toThrow(/tolerance/);
    expect(() =>
      verifyWebhookSignature(body, header, SECRET, 300, new Date((t - 301) * 1000))
    ).toThrow(/tolerance/);
  });

  it("rejects a changed body, another secret and malformed headers", () => {
    const header = signWebhook(SECRET, body, t);
    expect(() => verifyWebhookSignature('{"id":"evt_2"}', header, SECRET, 300, now)).toThrow(
      /signature/
    );
    expect(() => verifyWebhookSignature(body, header, "whsec_other", 300, now)).toThrow(
      /signature/
    );
    for (const bad of ["", "t=1", "v1=00", `t=abc,v1=${"0".repeat(64)}`, `t=${t},v1=zz`]) {
      expect(() => verifyWebhookSignature(body, bad, SECRET, 300, now)).toThrow();
    }
  });
});

describe("verifyPaymentEvent", () => {
  const paymentId = `pay_${"ab".repeat(16)}`;
  const reference = "order-42";
  const nonce = "11".repeat(32);
  let params: PaymentParams;
  let address: string;

  beforeAll(async () => {
    params = {
      ...PAYMENT_PARAMS,
      paymentRef: computePaymentRef({
        merchantPk: PAYMENT_PARAMS.merchantPk,
        paymentId,
        reference,
        nonce: hex.decode(nonce),
      }),
    };
    address = (await deriveContract(params, OPERATOR)).address;
  });

  function event(data: Record<string, unknown> = {}, type = "payment.paid") {
    return JSON.stringify({
      id: "evt_0123456789abcdef0123456789abcdef",
      type,
      createdAt: "2026-12-09T12:00:00.000Z",
      data: {
        paymentId,
        reference,
        nonce,
        status: "paid",
        amount: params.amount,
        fee: params.fee,
        paidAmount: params.amount,
        flags: [],
        contractAddress: address,
        params,
        txids: ["aa".repeat(32)],
        ...data,
      },
    });
  }

  const now = () => Math.floor(Date.now() / 1000);
  const verify = (body: string, header = signWebhook(SECRET, body, now())) =>
    verifyPaymentEvent(body, header, SECRET, 300, { operator: OPERATOR });

  it("returns the event when the HMAC, paymentRef and address all check out", async () => {
    const result = await verify(event());
    expect(result.id).toBe("evt_0123456789abcdef0123456789abcdef");
    expect(result.type).toBe("payment.paid");
    expect(result.data.paymentId).toBe(paymentId);
    expect(result.data.params).toEqual(params);
  });

  it("rejects a stale t", async () => {
    const body = event();
    await expect(verify(body, signWebhook(SECRET, body, now() - 301))).rejects.toThrow(/tolerance/);
  });

  it("rejects a changed body", async () => {
    const body = event();
    const header = signWebhook(SECRET, body, now());
    await expect(verify(event({ amount: 1 }), header)).rejects.toThrow(/signature/);
  });

  it("rejects params that do not hash to paymentRef (another order's contract)", async () => {
    // The gateway claims the money of `order-42` settled `order-43`.
    await expect(verify(event({ reference: "order-43" }))).rejects.toThrow(/paymentRef/);
    await expect(verify(event({ nonce: "22".repeat(32) }))).rejects.toThrow(/paymentRef/);
    await expect(verify(event({ paymentId: `pay_${"cd".repeat(16)}` }))).rejects.toThrow(
      /paymentRef/
    );
  });

  it("rejects an address the params do not derive to", async () => {
    const other = await deriveContract({ ...params, amount: params.amount + 1 }, OPERATOR);
    await expect(verify(event({ contractAddress: other.address }))).rejects.toThrow(/address/);
    // Params changed to match a different contract, paymentRef intact: still another address.
    await expect(
      verify(event({ params: { ...params, merchantScript: params.feeScript } }))
    ).rejects.toThrow(/address/);
  });

  it("rejects amounts that differ from the contract's", async () => {
    await expect(verify(event({ amount: params.amount - 1 }))).rejects.toThrow(/amount/);
    await expect(verify(event({ fee: params.fee + 1 }))).rejects.toThrow(/fee/);
  });

  it("checks the merchant key when the caller passes its own", async () => {
    const body = event();
    const header = signWebhook(SECRET, body, now());
    await expect(
      verifyPaymentEvent(body, header, SECRET, 300, {
        operator: OPERATOR,
        merchantPk: PAYMENT_PARAMS.buyerPk,
      })
    ).rejects.toThrow(/merchantPk/);
    await expect(
      verifyPaymentEvent(body, header, SECRET, 300, {
        operator: OPERATOR,
        merchantPk: PAYMENT_PARAMS.merchantPk,
      })
    ).resolves.toBeTruthy();
  });

  it("accepts payment.expired without a contract, but no other event type", async () => {
    const bare = { contractAddress: null, params: null, txids: [], paidAmount: null };
    await expect(
      verify(event({ ...bare, status: "expired" }, "payment.expired"))
    ).resolves.toBeTruthy();
    await expect(verify(event(bare))).rejects.toThrow(/contract/);
  });

  it("rejects an unknown event type", async () => {
    await expect(verify(event({}, "payment.stolen"))).rejects.toThrow();
  });
});
