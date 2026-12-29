import { hex } from "@scure/base";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readContractArtifacts } from "@/lib/contract/artifacts";
import { deriveContract } from "@/lib/contract/derive";
import { OPERATOR, PAYMENT_PARAMS } from "@/lib/contract/fixtures";
import type { PaymentParams } from "@/lib/contract/params";
import { computePaymentRef } from "@/lib/contract/payment-ref";
import { CONTRACT_VERSIONS } from "@/lib/contract/versions";
import { TEST_RATE_PUBKEY, testQuote } from "@/test/dia-oracle";
import {
  CURRENT_CONTRACT_VERSION,
  contractVersionOf,
  signWebhook,
  verifyPaymentEvent,
  verifyWebhookSignature,
  type VerifyPaymentEventOptions,
} from "./sign";

const SECRET = "whsec_test_secret";

describe("signWebhook", () => {
  it("matches the fixed vector t=<unix>,v1=hex(HMAC-SHA256(secret, `${t}.${body}`))", () => {
    expect(signWebhook(SECRET, '{"id":"evt_1"}', 1_700_000_000)).toBe(
      "t=1700000000,v1=248a374f50f943a28b0f6ab50faf9a7e7e29b710fa26df9fb1618b9bf8ea9c9a"
    );
  });
});

describe("contractVersionOf", () => {
  it("is sha256(sha256(artifact) ‖ sha256(disputedArtifact)) of the pinned artifact texts", () => {
    // Fixed vector: sha256(sha256("a") ‖ sha256("b")).
    expect(contractVersionOf("a", "b")).toBe(
      "e5a01fee14e0ed5c48714f22180f25ad8365b53f9779f79dc4a3d7e93963f94a"
    );
    const { artifact, disputedArtifact } = readContractArtifacts();
    expect(CURRENT_CONTRACT_VERSION).toBe(contractVersionOf(artifact, disputedArtifact));
    expect(contractVersionOf(disputedArtifact, artifact)).not.toBe(CURRENT_CONTRACT_VERSION);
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
  /** The merchant's own evidence: its key and its payout script. */
  let mine: VerifyPaymentEventOptions;

  beforeAll(async () => {
    // Registered now, with the default windows (7 and 3 days).
    const claimAt = Math.floor(Date.now() / 1000) + 604_800;
    params = {
      ...PAYMENT_PARAMS,
      claimAt,
      arbitrateBy: claimAt + 259_200,
      paymentRef: computePaymentRef({
        merchantPk: PAYMENT_PARAMS.merchantPk,
        paymentId,
        reference,
        nonce: hex.decode(nonce),
      }),
    };
    address = (await deriveContract(params, OPERATOR)).address;
    mine = {
      operator: { ...OPERATOR, dust: 330 },
      merchantPk: PAYMENT_PARAMS.merchantPk,
      payoutScripts: [PAYMENT_PARAMS.merchantScript],
      arbiterPk: PAYMENT_PARAMS.arbiterPk,
      maxFeeBps: 100,
      timing: { arbitrationSec: 259_200, renewalWindowSec: 86_400 },
    };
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
        contractVersion: CURRENT_CONTRACT_VERSION,
        contractAddress: address,
        params,
        txids: ["aa".repeat(32)],
        ...data,
      },
    });
  }

  const now = () => Math.floor(Date.now() / 1000);
  const sign = (body: string) => signWebhook(SECRET, body, now());
  const verify = (
    body: string,
    header = sign(body),
    options: Partial<VerifyPaymentEventOptions> = {}
  ) => verifyPaymentEvent(body, header, SECRET, 300, { ...mine, ...options });

  it("returns the event when the HMAC, the merchant's evidence and the contract check out", async () => {
    const result = await verify(event());
    expect(result.id).toBe("evt_0123456789abcdef0123456789abcdef");
    expect(result.type).toBe("payment.paid");
    expect(result.data.paymentId).toBe(paymentId);
    expect(result.data.params).toEqual(params);
    // Keys and scripts compare case-insensitively; any accepted payout script will do.
    await expect(
      verify(event(), undefined, {
        merchantPk: PAYMENT_PARAMS.merchantPk.toUpperCase(),
        payoutScripts: [PAYMENT_PARAMS.feeScript, PAYMENT_PARAMS.merchantScript.toUpperCase()],
      })
    ).resolves.toBeTruthy();
  });

  it("rejects a stale t", async () => {
    const body = event();
    await expect(verify(body, signWebhook(SECRET, body, now() - 301))).rejects.toThrow(/tolerance/);
  });

  it("rejects a changed body", async () => {
    await expect(verify(event({ amount: 1 }), sign(event()))).rejects.toThrow(/signature/);
  });

  it("requires the merchant key and the accepted payout scripts", async () => {
    const body = event();
    const header = sign(body);
    const call = (options: unknown) =>
      verifyPaymentEvent(body, header, SECRET, 300, options as VerifyPaymentEventOptions);
    await expect(call(undefined)).rejects.toThrow(/merchantPk/);
    await expect(call({ payoutScripts: mine.payoutScripts })).rejects.toThrow(/merchantPk/);
    await expect(call({ ...mine, merchantPk: "" })).rejects.toThrow(/merchantPk/);
    await expect(call({ ...mine, merchantPk: undefined })).rejects.toThrow(/merchantPk/);
    await expect(call({ merchantPk: mine.merchantPk })).rejects.toThrow(/payoutScripts/);
    await expect(call({ ...mine, payoutScripts: [] })).rejects.toThrow(/payoutScripts/);
    await expect(call({ ...mine, payoutScripts: [""] })).rejects.toThrow(/payoutScripts/);
    await expect(call({ ...mine, payoutScripts: "5120" })).rejects.toThrow(/payoutScripts/);
    await expect(call({ ...mine, arbiterPk: undefined })).rejects.toThrow(/arbiterPk/);
    await expect(call({ ...mine, arbiterPk: "03" })).rejects.toThrow(/arbiterPk/);
    await expect(call({ ...mine, maxFeeBps: undefined })).rejects.toThrow(/maxFeeBps/);
    await expect(call({ ...mine, maxFeeBps: 1.5 })).rejects.toThrow(/maxFeeBps/);
    await expect(call({ ...mine, maxFeeBps: 10_001 })).rejects.toThrow(/maxFeeBps/);
    await expect(call({ ...mine, timing: undefined })).rejects.toThrow(/timing/);
    await expect(call({ ...mine, timing: { arbitrationSec: 1 } })).rejects.toThrow(/timing/);
  });

  /** An event the gateway made internally consistent: params changed, address re-derived. */
  async function rebuilt(changes: Partial<PaymentParams>) {
    const theirs = { ...params, ...changes };
    const theirAddress = (await deriveContract(theirs, OPERATOR)).address;
    return event({ params: theirs, contractAddress: theirAddress, fee: theirs.fee });
  }

  it("rejects an arbiter key the merchant did not pin", async () => {
    await expect(verify(await rebuilt({ arbiterPk: PAYMENT_PARAMS.buyerPk }))).rejects.toThrow(
      /arbiterPk/
    );
    // Case-insensitive match on the pinned key.
    await expect(
      verify(event(), undefined, { arbiterPk: PAYMENT_PARAMS.arbiterPk.toUpperCase() })
    ).resolves.toBeTruthy();
  });

  it("rejects a fee above the merchant's maximum percentage", async () => {
    await expect(verify(await rebuilt({ fee: params.fee + 1 }))).rejects.toThrow(/fee/);
    await expect(verify(event(), undefined, { maxFeeBps: 99 })).rejects.toThrow(/fee/);
    // A lower fee is the merchant's gain, not a risk.
    await expect(verify(await rebuilt({ fee: 330 }))).resolves.toBeTruthy();
  });

  it("rejects a renewal cap that is not the standard one", async () => {
    await expect(verify(await rebuilt({ maxRenewFee: params.maxRenewFee - 1 }))).rejects.toThrow(
      /maxRenewFee/
    );
    await expect(verify(await rebuilt({ maxRenewFee: params.maxRenewFee + 1 }))).rejects.toThrow(
      /maxRenewFee/
    );
  });

  it("rejects timing that is not the gateway's published timing", async () => {
    await expect(verify(await rebuilt({ renewalWindow: 3_600 }))).rejects.toThrow(/renewalWindow/);
    await expect(verify(await rebuilt({ arbitrateBy: params.claimAt + 60 }))).rejects.toThrow(
      /arbitrateBy/
    );
  });

  it("rejects a claimAt further away than one dispute window from now", async () => {
    const timing = { ...mine.timing, disputeWindowSec: 604_800 };
    await expect(verify(event(), undefined, { timing })).resolves.toBeTruthy();
    const far = params.claimAt + 3_600;
    const later = await rebuilt({ claimAt: far, arbitrateBy: far + 259_200 });
    await expect(verify(later, undefined, { timing })).rejects.toThrow(/claimAt/);
    // Without the published window: 14 days at most.
    await expect(verify(later)).resolves.toBeTruthy();
    const years = params.claimAt + 5 * 365 * 86_400;
    await expect(
      verify(await rebuilt({ claimAt: years, arbitrateBy: years + 259_200 }))
    ).rejects.toThrow(/claimAt/);
    // A late event of a payment whose window has ended is fine.
    const past = Math.floor(Date.now() / 1000) - 86_400;
    await expect(
      verify(await rebuilt({ claimAt: past, arbitrateBy: past + 259_200 }), undefined, { timing })
    ).resolves.toBeTruthy();
    const bad = { ...mine.timing, disputeWindowSec: -1 };
    await expect(verify(event(), undefined, { timing: bad })).rejects.toThrow(/disputeWindowSec/);
  });

  it("rejects timing outside this app's bounds, even when the merchant recorded it", async () => {
    const body = await rebuilt({ arbitrateBy: params.claimAt + 60 });
    await expect(
      verify(body, undefined, { timing: { arbitrationSec: 60, renewalWindowSec: 86_400 } })
    ).rejects.toThrow(/outside the accepted bounds/);
  });

  it("rejects params the contract's own rules refuse", async () => {
    await expect(verify(await rebuilt({ fee: 1 }))).rejects.toThrow(/invalid payment parameters/);
  });

  it("rejects a contract for another merchant key", async () => {
    await expect(
      verify(event(), undefined, { merchantPk: PAYMENT_PARAMS.buyerPk })
    ).rejects.toThrow(/merchantPk/);
  });

  it("rejects a payout script the merchant does not accept, however consistent the event", async () => {
    // A compromised gateway rebuilds the contract with its own payout script: paymentRef and
    // address match (it derives them itself), the HMAC too (it holds the secret).
    const theirs = { ...params, merchantScript: PAYMENT_PARAMS.feeScript };
    const theirAddress = (await deriveContract(theirs, OPERATOR)).address;
    await expect(verify(event({ params: theirs, contractAddress: theirAddress }))).rejects.toThrow(
      /merchantScript/
    );
    await expect(
      verify(event(), undefined, { payoutScripts: [PAYMENT_PARAMS.buyerRefundScript] })
    ).rejects.toThrow(/merchantScript/);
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
      verify(event({ params: { ...params, buyerRefundScript: params.feeScript } }))
    ).rejects.toThrow(/address/);
  });

  it("verifies an event of a payment on an older contract version with that version's artifacts", async () => {
    const v1 = CONTRACT_VERSIONS.find((v) => v.label === "v1")!;
    const old = (await deriveContract(params, OPERATOR, v1)).address;
    expect(old).not.toBe(address);
    await expect(
      verify(event({ contractVersion: v1.id, contractAddress: old }))
    ).resolves.toBeTruthy();
    // The right version label does not bless the other version's address.
    await expect(verify(event({ contractVersion: v1.id }))).rejects.toThrow(/address/);
  });

  it("rejects a contract version this verifier does not derive with", async () => {
    await expect(verify(event({ contractVersion: "00".repeat(32) }))).rejects.toThrow(
      /contractVersion/
    );
  });

  it("rejects amounts that differ from the contract's", async () => {
    await expect(verify(event({ amount: params.amount - 1 }))).rejects.toThrow(/amount/);
    await expect(verify(event({ fee: params.fee + 1 }))).rejects.toThrow(/fee/);
  });

  it("accepts payment.expired without a contract, but no other event type", async () => {
    const bare = { contractAddress: null, params: null, txids: [], paidAmount: null };
    await expect(
      verify(event({ ...bare, status: "expired" }, "payment.expired"))
    ).resolves.toBeTruthy();
    await expect(verify(event(bare))).rejects.toThrow(/contract/);
  });

  it("accepts a refund event with or without the refunded amount (payloads from before it)", async () => {
    const refunded = (extra: Record<string, unknown>) =>
      event({ status: "refunded", ...extra }, "payment.refunded");
    await expect(verify(refunded({ refundAmount: 12_345 }))).resolves.toBeTruthy();
    await expect(verify(refunded({ refundAmount: null }))).resolves.toBeTruthy();
    await expect(verify(refunded({}))).resolves.toBeTruthy();
  });

  it("accepts an event with or without its sequence, with the late flag", async () => {
    const result = await verify(event({ sequence: 2, flags: ["late"] }));
    expect(result.data).toMatchObject({ sequence: 2, flags: ["late"] });
    expect((await verify(event())).data.sequence).toBeUndefined();
  });

  it("accepts payment.release_signed only with status paid", async () => {
    await expect(verify(event({ status: "paid" }, "payment.release_signed"))).resolves.toBeTruthy();
    await expect(
      verify(event({ status: "release_signed" }, "payment.release_signed"))
    ).rejects.toThrow(/status/);
  });

  describe("of a payment priced in a currency", () => {
    beforeEach(() => {
      vi.stubEnv("NEXT_PUBLIC_TEST_RATE_SIGNER", TEST_RATE_PUBKEY);
      vi.stubEnv("NEXT_PUBLIC_ALLOW_TEST_TIMING", "");
    });
    afterEach(() => vi.unstubAllEnvs());

    /** One bitcoin is $50,000 at the test oracle: one cent is 20 sats. */
    const price = () => ({ currency: "USD", value: params.amount / 20 });
    /** Fixed when the buyer registered: one dispute window before `claimAt`. */
    const rate = (fixedAt = params.claimAt - 604_800) => ({
      fixedAt,
      quotes: [testQuote("BTC/USD", fixedAt)],
    });
    const priced = (data: Record<string, unknown> = {}, type?: string) =>
      event({ price: price(), rate: rate(), ...data }, type);
    const bare = { contractAddress: null, params: null, txids: [], paidAmount: null };
    const unopened = { ...bare, status: "expired", amount: null, fee: null };

    it("returns the price and the rate that give the contract's amount", async () => {
      const sent = rate();
      const result = await verify(priced({ rate: sent }));
      expect(result.data.price).toEqual(price());
      expect(result.data.rate).toEqual(sent);
    });

    it("rejects a rate that does not verify", async () => {
      const good = rate();
      const [quote] = good.quotes;
      const signature = (quote.signature[0] === "0" ? "1" : "0") + quote.signature.slice(1);
      await expect(
        verify(priced({ rate: { ...good, quotes: [{ ...quote, signature }] } }))
      ).rejects.toThrow("rate does not verify");
      // Signed, but not made for this contract: its window is not 1 to 14 days after the rate.
      for (const fixedAt of [params.claimAt - 15 * 86_400, params.claimAt - 3_600]) {
        await expect(verify(priced({ rate: rate(fixedAt) }))).rejects.toThrow(
          "rate does not verify"
        );
      }
    });

    it("rejects an amount that is not the price at the rate", async () => {
      await expect(
        verify(priced({ price: { currency: "USD", value: params.amount / 20 + 1 } }))
      ).rejects.toThrow("amount is not the price at the event's rate");
    });

    it("rejects a price without its rate, a rate without a price and a price that is none", async () => {
      await expect(verify(priced({ rate: null }))).rejects.toThrow("rate does not verify");
      await expect(verify(priced({ rate: undefined }))).rejects.toThrow("rate does not verify");
      await expect(verify(event({ rate: rate() }))).rejects.toThrow(/Malformed event: rate/);
      for (const bad of [
        { currency: "GBP", value: 5000 },
        { currency: "USD", value: 1.5 },
        { currency: "USD" },
        "50.00",
      ]) {
        await expect(verify(priced({ price: bad }))).rejects.toThrow(/Malformed event: price/);
      }
    });

    it("accepts payment.expired of a payment nobody opened: a price and no sats", async () => {
      const body = priced({ ...unopened, rate: null }, "payment.expired");
      await expect(verify(body)).resolves.toMatchObject({
        data: { amount: null, fee: null, price: price() },
      });
      for (const extra of [{ amount: 100 }, { fee: 1 }, { rate: rate() }]) {
        const data = { ...unopened, rate: null, ...extra };
        await expect(verify(priced(data, "payment.expired"))).rejects.toThrow(/Malformed event/);
      }
    });

    it("rejects a null amount or fee on any other event", async () => {
      for (const data of [{ amount: null }, { fee: null }]) {
        await expect(verify(priced(data))).rejects.toThrow(/Malformed event: amount/);
        await expect(verify(event(data))).rejects.toThrow(/Malformed event: amount/);
      }
      await expect(verify(priced({ ...unopened, status: "paid" }))).rejects.toThrow(
        /Malformed event: amount/
      );
      // In sats there are always sats, an expired checkout included.
      await expect(verify(event(unopened, "payment.expired"))).rejects.toThrow(
        /Malformed event: amount/
      );
    });

    it("accepts the price fields set to null on a sats event", async () => {
      await expect(verify(event({ price: null, rate: null }))).resolves.toBeTruthy();
    });
  });

  it("rejects a malformed event: type, status, amounts, flags, txids, version", async () => {
    const malformed: [Record<string, unknown>, string?][] = [
      [{}, "payment.stolen"],
      [{ status: "released" }],
      [{ status: "paid" }, "payment.released"],
      [{ paidAmount: -1 }],
      [{ paidAmount: "100000" }],
      [{ refundAmount: -1 }],
      [{ refundAmount: "5" }],
      [{ sequence: 0 }],
      [{ sequence: "1" }],
      [{ flags: "underpaid" }],
      [{ flags: [1] }],
      [{ txids: ["not-a-txid"] }],
      [{ txids: "aa".repeat(32) }],
      [{ contractVersion: undefined }],
      [{ contractVersion: "v1" }],
    ];
    for (const [data, type] of malformed) {
      await expect(verify(event(data, type))).rejects.toThrow(/Malformed event/);
    }
  });
});
