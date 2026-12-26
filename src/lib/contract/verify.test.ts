import { ArkAddress } from "@arkade-os/sdk";
import { schnorr } from "@noble/curves/secp256k1.js";
import { hex } from "@scure/base";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { addressToScript } from "@/lib/ark/address";
import type { OperatorInfo } from "@/lib/ark/operator";
import { currentAudience } from "@/lib/auth/audience";
import { signMessage } from "@/lib/auth/signature";
import { bodySha256Hex, canonicalSignedMessage } from "@/lib/auth/signed-envelope";
import type { SignedActionRecord } from "@/lib/auth/verify-signed-action";
import { FEE_SETTINGS_PATH } from "@/lib/fee-address";
import { MERCHANT_SETTINGS_PATH } from "@/lib/merchant/settings";
import { testKey } from "@/test/sign-request";
import { deriveContract } from "./derive";
import { computeFee, computeMaxRenewFee } from "./fee";
import { walletAddressForKey } from "@/lib/refund-wallet";
import { OPERATOR } from "./fixtures";
import type { PaymentParams } from "./params";
import { computePaymentRef } from "./payment-ref";
import { CONTRACT_VERSIONS, CURRENT_VERSION } from "./versions";
import {
  verifyDisputeForArbiter,
  verifyMerchantPayment,
  verifyPaymentContract,
  type VerifyArbiterInput,
  type VerifyMerchantInput,
  type VerifyPaymentInput,
} from "./verify";

// A whole honest checkout: real keys, real signed actions, addresses on the operator's key. Each
// test then plays a malicious server that changes one thing and re-derives a consistent address,
// so only the independent check for that thing can catch it.

const operator: OperatorInfo = { ...OPERATOR, dust: 330 };
const signerXOnly = hex.decode(operator.signerPubkey).slice(1);
const otherOperator: OperatorInfo = { ...operator, signerPubkey: testKey().pubkey };

/** An Arkade address on `serverKey` (x-only) with a random taproot key. */
function arkAddress(serverKey: Uint8Array = signerXOnly): string {
  return new ArkAddress(
    serverKey,
    schnorr.getPublicKey(schnorr.utils.randomSecretKey()),
    "tark"
  ).encode();
}

function signPut(key: ReturnType<typeof testKey>, path: string, body: unknown): SignedActionRecord {
  const text = JSON.stringify(body);
  const bodySha256 = bodySha256Hex(new TextEncoder().encode(text));
  const envelope = {
    audience: currentAudience(),
    method: "PUT",
    path,
    ts: 1_700_000_000_000,
    nonce: crypto.randomUUID(),
  };
  return {
    id: 1,
    pubkey: key.pubkey,
    ...envelope,
    bodySha256,
    body: text,
    signature: signMessage(canonicalSignedMessage({ ...envelope, bodySha256 }), key.privateKey),
  };
}

const merchant = testKey();
const arbiter = testKey();
const buyer = testKey();
const FEE_BPS = 100;
const AMOUNT = 100_000;
const PAYMENT_ID = "pay_" + "ab".repeat(16);
const REFERENCE = "order-42";
const NONCE = "cd".repeat(32);
const REGISTERED_AT = 1_800_000_000;
const GATEWAY = {
  disputeWindowSec: 7 * 86_400,
  arbitrationSec: 3 * 86_400,
  renewalWindowSec: 86_400,
  payWindowSec: 1_800,
};

const payoutAddress = arkAddress();
const feeAddress = arkAddress();
const refundAddress = arkAddress();
const payoutAction = signPut(merchant, MERCHANT_SETTINGS_PATH, {
  displayName: "Acme Coffee",
  payoutAddress,
});
const feeAction = signPut(arbiter, FEE_SETTINGS_PATH, { feeBps: FEE_BPS, feeAddress });

const honestParams: PaymentParams = {
  amount: AMOUNT,
  fee: computeFee(AMOUNT, FEE_BPS, operator.dust),
  merchantPk: merchant.pubkey,
  buyerPk: buyer.pubkey,
  arbiterPk: arbiter.pubkey,
  merchantScript: addressToScript(payoutAddress),
  buyerRefundScript: addressToScript(refundAddress),
  feeScript: addressToScript(feeAddress),
  claimAt: REGISTERED_AT + GATEWAY.disputeWindowSec,
  arbitrateBy: REGISTERED_AT + GATEWAY.disputeWindowSec + GATEWAY.arbitrationSec,
  renewalWindow: GATEWAY.renewalWindowSec,
  maxRenewFee: computeMaxRenewFee(AMOUNT),
  paymentRef: computePaymentRef({
    merchantPk: merchant.pubkey,
    paymentId: PAYMENT_ID,
    reference: REFERENCE,
    nonce: hex.decode(NONCE),
  }),
};

let honestAddress: string;

beforeAll(async () => {
  honestAddress = (await deriveContract(honestParams, operator)).address;
});

function input(overrides: Partial<VerifyPaymentInput> = {}): VerifyPaymentInput {
  return {
    params: honestParams,
    address: honestAddress,
    paymentId: PAYMENT_ID,
    reference: REFERENCE,
    nonce: NONCE,
    merchantSettingsAction: payoutAction,
    feeAddressAction: feeAction,
    arbiterPin: arbiter.pubkey,
    operator,
    gateway: GATEWAY,
    expected: {
      amount: AMOUNT,
      merchantPk: merchant.pubkey,
      buyerPk: buyer.pubkey,
      buyerRefundAddress: refundAddress,
      registeredAt: REGISTERED_AT,
    },
    ...overrides,
  };
}

/** What a malicious server returns: tampered parameters and the address they really derive to. */
async function tampered(patch: Partial<PaymentParams>, on = operator) {
  const params = { ...honestParams, ...patch };
  return { params, address: (await deriveContract(params, on)).address };
}

async function mismatches(overrides: Partial<VerifyPaymentInput>) {
  const result = await verifyPaymentContract(input(overrides));
  return result.ok ? [] : result.mismatches;
}

describe("verifyPaymentContract", () => {
  it("accepts the honest checkout and returns what it verified", async () => {
    const result = await verifyPaymentContract(input());
    expect(result).toMatchObject({
      ok: true,
      address: honestAddress,
      displayName: "Acme Coffee",
      feeBps: FEE_BPS,
    });
  });

  // Review Focus 4: each field a malicious server could swap is caught by its own check.
  it("names merchantScript when the payout script is not the merchant's signed one", async () => {
    expect(
      await mismatches(await tampered({ merchantScript: addressToScript(arkAddress()) }))
    ).toEqual(["merchantScript"]);
  });

  it("names feeScript when the fee script is not the arbiter-signed one", async () => {
    expect(await mismatches(await tampered({ feeScript: addressToScript(arkAddress()) }))).toEqual([
      "feeScript",
    ]);
  });

  it("names arbiterPk when the contract's arbiter is not the pinned key", async () => {
    expect(await mismatches(await tampered({ arbiterPk: testKey().pubkey }))).toEqual([
      "arbiterPk",
    ]);
  });

  it("names arbiterParty when the merchant or the buyer is the arbiter, in either parity", async () => {
    const twin = `${arbiter.pubkey.startsWith("02") ? "03" : "02"}${arbiter.pubkey.slice(2)}`;
    expect(await mismatches({})).not.toContain("arbiterParty");
    for (const key of [arbiter.pubkey, twin]) {
      expect(await mismatches(await tampered({ buyerPk: key }))).toContain("arbiterParty");
      expect(await mismatches(await tampered({ merchantPk: key }))).toContain("arbiterParty");
    }
  });

  it("names amount when the contract asks for another amount than the checkout shows", async () => {
    const amount = 120_000;
    const patch = {
      amount,
      fee: computeFee(amount, FEE_BPS, operator.dust),
      maxRenewFee: computeMaxRenewFee(amount),
    };
    expect(await mismatches(await tampered(patch))).toEqual(["amount"]);
  });

  it("names fee when the fee is not the signed percentage of the amount", async () => {
    expect(await mismatches(await tampered({ fee: honestParams.fee + 500 }))).toEqual(["fee"]);
  });

  it("names paymentRef when the reference does not bind this payment", async () => {
    const paymentRef = computePaymentRef({
      merchantPk: merchant.pubkey,
      paymentId: PAYMENT_ID,
      reference: "another-order",
      nonce: hex.decode(NONCE),
    });
    expect(await mismatches(await tampered({ paymentRef }))).toEqual(["paymentRef"]);
  });

  it("names operator when the address was derived for another operator key", async () => {
    const { params, address } = await tampered({}, otherOperator);
    const names = await mismatches({ params, address });
    expect(names).toContain("operator");
    expect(names).toContain("address");
  });

  it("names address when the address is not the one the parameters derive to", async () => {
    expect(await mismatches({ address: arkAddress() })).toEqual(["address"]);
  });

  it("names the timing and renewal fields the gateway did not publish", async () => {
    expect(await mismatches(await tampered({ renewalWindow: 2 * 86_400 }))).toEqual([
      "renewalWindow",
    ]);
    expect(await mismatches(await tampered({ maxRenewFee: honestParams.maxRenewFee - 1 }))).toEqual(
      ["maxRenewFee"]
    );
    const claimAt = honestParams.claimAt - 86_400; // a one-day-shorter dispute window
    expect(
      await mismatches(await tampered({ claimAt, arbitrateBy: claimAt + GATEWAY.arbitrationSec }))
    ).toEqual(["claimAt"]);
    expect(await mismatches(await tampered({ arbitrateBy: honestParams.arbitrateBy - 1 }))).toEqual(
      ["arbitrateBy"]
    );
  });

  it("tolerates a small clock difference at registration", async () => {
    const claimAt = honestParams.claimAt + 60;
    const patch = { claimAt, arbitrateBy: claimAt + GATEWAY.arbitrationSec };
    expect(await mismatches(await tampered(patch))).toEqual([]);
  });

  it("names buyerPk and buyerRefundScript when they are not what this browser chose", async () => {
    expect(await mismatches(await tampered({ buyerPk: testKey().pubkey }))).toEqual(["buyerPk"]);
    const buyerRefundScript = addressToScript(arkAddress());
    expect(await mismatches(await tampered({ buyerRefundScript }))).toEqual(["buyerRefundScript"]);
  });

  it("with refundToBuyerKey, requires the refund to be the buyer key's own address", async () => {
    const own = walletAddressForKey(buyer.pubkey, operator);
    const expected = (buyerRefundAddress: string) => ({
      ...input().expected,
      buyerRefundAddress,
      refundToBuyerKey: true,
    });
    const ownContract = await tampered({ buyerRefundScript: addressToScript(own) });
    expect(await mismatches({ ...ownContract, expected: expected(own) })).toEqual([]);
    // Another address fails even when it is exactly what `expected` says was entered.
    const other = arkAddress();
    const otherContract = await tampered({ buyerRefundScript: addressToScript(other) });
    expect(await mismatches({ ...otherContract, expected: expected(other) })).toEqual([
      "buyerRefundScript",
    ]);
  });

  it("names merchantPk when the contract's merchant is not the one this checkout shows", async () => {
    const other = testKey();
    const otherAction = signPut(other, MERCHANT_SETTINGS_PATH, {
      displayName: "Acme Coffee",
      payoutAddress,
    });
    const paymentRef = computePaymentRef({
      merchantPk: other.pubkey,
      paymentId: PAYMENT_ID,
      reference: REFERENCE,
      nonce: hex.decode(NONCE),
    });
    const server = await tampered({ merchantPk: other.pubkey, paymentRef });
    expect(await mismatches({ ...server, merchantSettingsAction: otherAction })).toEqual([
      "merchantPk",
    ]);
  });

  it("checks the payout action: signer, extra fields and operator key", async () => {
    // Signed by someone else than the contract's merchant.
    const forged = signPut(testKey(), MERCHANT_SETTINGS_PATH, {
      displayName: "Acme Coffee",
      payoutAddress,
    });
    expect(await mismatches({ merchantSettingsAction: forged })).toEqual(["merchantScript"]);
    // A pre-split body that also carries the webhook URL is never accepted.
    const withWebhook = signPut(merchant, MERCHANT_SETTINGS_PATH, {
      displayName: "Acme Coffee",
      payoutAddress,
      webhookUrl: "https://shop.example/hook",
    });
    expect(await mismatches({ merchantSettingsAction: withWebhook })).toEqual(["merchantScript"]);
    // A payout address on another operator key.
    const elsewhere = arkAddress(hex.decode(otherOperator.signerPubkey).slice(1));
    const action = signPut(merchant, MERCHANT_SETTINGS_PATH, {
      displayName: "Acme Coffee",
      payoutAddress: elsewhere,
    });
    const server = await tampered({ merchantScript: addressToScript(elsewhere) });
    expect(await mismatches({ ...server, merchantSettingsAction: action })).toEqual([
      "merchantScript",
    ]);
    expect(await mismatches({ merchantSettingsAction: null })).toEqual(["merchantScript"]);
  });

  it("checks the fee action against the pin, never against the server's arbiter key", async () => {
    // Signed by a key the server presents as the arbiter: the pin decides.
    const impostor = testKey();
    const action = signPut(impostor, FEE_SETTINGS_PATH, { feeBps: FEE_BPS, feeAddress });
    const server = await tampered({ arbiterPk: impostor.pubkey });
    const names = await mismatches({ ...server, feeAddressAction: action });
    expect(names).toContain("arbiterPk");
    expect(names).toContain("feeScript");
    // No pin (storage unavailable or a pin mismatch): nothing about the arbiter can be trusted.
    expect(await mismatches({ arbiterPin: null })).toEqual(
      expect.arrayContaining(["arbiterPk", "feeScript"])
    );
  });

  it("checks the fee address' operator key", async () => {
    const elsewhere = arkAddress(hex.decode(otherOperator.signerPubkey).slice(1));
    const action = signPut(arbiter, FEE_SETTINGS_PATH, { feeBps: FEE_BPS, feeAddress: elsewhere });
    const server = await tampered({ feeScript: addressToScript(elsewhere) });
    expect(await mismatches({ ...server, feeAddressAction: action })).toEqual(["feeScript"]);
  });

  it("runs validatePaymentParams with the operator's own dust", async () => {
    // A dust the operator reports higher than the fee: the fee floor rule fails.
    const names = await mismatches({ operator: { ...operator, dust: 5_000 } });
    expect(names).toContain("fee");
  });

  it("rejects malformed parameters without deriving anything", async () => {
    expect(await mismatches({ params: { ...honestParams, amount: "100000" } })).toEqual(["params"]);
    expect(await mismatches({ params: null })).toEqual(["params"]);
  });
});

// The merchant's dashboard: the payout must be signed by the key in the merchant's browser, and
// may be any payout address the merchant signed (it may have changed since the payment).
describe("verifyMerchantPayment", () => {
  function merchantInput(overrides: Partial<VerifyMerchantInput> = {}): VerifyMerchantInput {
    return {
      params: honestParams,
      address: honestAddress,
      paymentId: PAYMENT_ID,
      reference: REFERENCE,
      nonce: NONCE,
      payoutActions: [payoutAction],
      feeAddressAction: feeAction,
      arbiterPin: arbiter.pubkey,
      operator,
      gateway: GATEWAY,
      knownAtSec: REGISTERED_AT,
      expected: {
        amount: AMOUNT,
        merchantPk: merchant.pubkey,
        buyerPk: buyer.pubkey,
        buyerRefundAddress: refundAddress,
        claimAt: honestParams.claimAt,
      },
      ...overrides,
    };
  }

  async function merchantMismatches(overrides: Partial<VerifyMerchantInput>) {
    const result = await verifyMerchantPayment(merchantInput(overrides));
    return result.ok ? [] : result.mismatches;
  }

  it("accepts the honest contract against the merchant's own key", async () => {
    const result = await verifyMerchantPayment(merchantInput());
    expect(result).toMatchObject({ ok: true, address: honestAddress, displayName: "Acme Coffee" });
  });

  it("blocks a contract whose buyer is the arbiter", async () => {
    const twin = `${arbiter.pubkey.startsWith("02") ? "03" : "02"}${arbiter.pubkey.slice(2)}`;
    expect(await merchantMismatches(await tampered({ buyerPk: twin }))).toContain("arbiterParty");
  });

  it("accepts an older signed payout address after a settings change", async () => {
    const newer = signPut(merchant, MERCHANT_SETTINGS_PATH, {
      displayName: "Acme Coffee",
      payoutAddress: arkAddress(),
    });
    expect(await merchantMismatches({ payoutActions: [newer, payoutAction] })).toEqual([]);
  });

  it("blocks a contract that is not for this browser's key", async () => {
    const other = testKey();
    const shown = merchantInput().expected;
    expect(await merchantMismatches({ expected: { ...shown, merchantPk: other.pubkey } })).toEqual(
      expect.arrayContaining(["merchantPk", "merchantScript"])
    );
  });

  it("blocks a payout the merchant never signed, even when another key signed it", async () => {
    const attacker = arkAddress();
    const forged = signPut(testKey(), MERCHANT_SETTINGS_PATH, {
      displayName: "Acme Coffee",
      payoutAddress: attacker,
    });
    const server = await tampered({ merchantScript: addressToScript(attacker) });
    expect(await merchantMismatches({ ...server, payoutActions: [forged, payoutAction] })).toEqual([
      "merchantScript",
    ]);
  });

  it("blocks when the server shows other terms than the contract's", async () => {
    const shown = merchantInput().expected;
    expect(await merchantMismatches({ expected: { ...shown, amount: AMOUNT + 1 } })).toEqual([
      "amount",
    ]);
    expect(
      await merchantMismatches({ expected: { ...shown, claimAt: shown.claimAt + 1 } })
    ).toEqual(["claimAt"]);
    expect(
      await merchantMismatches({ expected: { ...shown, buyerRefundAddress: arkAddress() } })
    ).toEqual(["buyerRefundScript"]);
  });

  // The displayed claimAt is the server's too: a gateway colluding with a buyer shows the one it
  // registered, and the merchant could never claim.
  it("blocks a claimAt further away than the longest window, whatever the server shows", async () => {
    const far = async (claimAt: number) => ({
      ...(await tampered({ claimAt, arbitrateBy: claimAt + GATEWAY.arbitrationSec })),
      expected: { ...merchantInput().expected, claimAt },
    });
    const max = REGISTERED_AT + 14 * 86_400;
    expect(await merchantMismatches(await far(REGISTERED_AT + 10 * 365 * 86_400))).toEqual([
      "timing",
    ]);
    expect(await merchantMismatches(await far(max + 601))).toEqual(["timing"]);
    expect(await merchantMismatches(await far(max + 600))).toEqual([]);
    // By default the anchor is this browser's clock.
    const now = Math.floor(Date.now() / 1000);
    expect(
      await merchantMismatches({ ...(await far(now + 365 * 86_400)), knownAtSec: undefined })
    ).toEqual(["timing"]);
  });

  it("blocks without any signed payout", async () => {
    expect(await merchantMismatches({ payoutActions: [] })).toEqual(["merchantScript"]);
  });
});

// The gateway publishes its own timing: one that lies in the config AND in the contract is consistent,
// so only the bounds bundled in this app can refuse it.
describe("timing bounds", () => {
  afterEach(() => vi.unstubAllEnvs());

  async function consistentLie(patch: Partial<typeof GATEWAY>) {
    const gateway = { ...GATEWAY, ...patch };
    const claimAt = REGISTERED_AT + gateway.disputeWindowSec;
    const server = await tampered({
      claimAt,
      arbitrateBy: claimAt + gateway.arbitrationSec,
      renewalWindow: gateway.renewalWindowSec,
    });
    return { ...server, gateway };
  }

  it.each([
    { disputeWindowSec: 1 },
    { disputeWindowSec: 86_399 },
    { disputeWindowSec: 365 * 86_400 },
    { arbitrationSec: 60 },
    { arbitrationSec: 365 * 86_400 },
    { renewalWindowSec: 60 },
    { payWindowSec: 30 * 86_400 },
  ])("blocks a consistent gateway that publishes %o", async (patch) => {
    expect(await mismatches(await consistentLie(patch))).toEqual(["timing"]);
  });

  it("accepts the bounds themselves", async () => {
    expect(await mismatches(await consistentLie({ disputeWindowSec: 86_400 }))).toEqual([]);
  });

  it("honours the test switch in development only", async () => {
    vi.stubEnv("NEXT_PUBLIC_ALLOW_TEST_TIMING", "true");
    vi.stubEnv("NODE_ENV", "development");
    expect(await mismatches(await consistentLie({ disputeWindowSec: 240 }))).toEqual([]);
    // In production the evidence audience comes from APP_URL only: keep it the one the fixtures signed for.
    vi.stubEnv("APP_URL", "http://localhost:3000");
    vi.stubEnv("NODE_ENV", "production");
    expect(await mismatches(await consistentLie({ disputeWindowSec: 240 }))).toEqual(["timing"]);
  });
});

describe("verifyDisputeForArbiter", () => {
  const arbiterInput = (overrides: Partial<VerifyArbiterInput> = {}): VerifyArbiterInput => ({
    params: honestParams,
    address: honestAddress,
    paymentId: PAYMENT_ID,
    reference: REFERENCE,
    nonce: NONCE,
    arbiterPubkey: arbiter.pubkey,
    operator,
    expected: { amount: AMOUNT, fee: honestParams.fee },
    ...overrides,
  });

  it("accepts the honest contract and returns the derived scripts", async () => {
    const result = await verifyDisputeForArbiter(arbiterInput());
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.derived.address).toBe(honestAddress);
      expect(result.params).toEqual(honestParams);
    }
  });

  it("flags an address that is not the parameters' contract", async () => {
    const other = await deriveContract({ ...honestParams, claimAt: 1 }, operator);
    const result = await verifyDisputeForArbiter(arbiterInput({ address: other.address }));
    expect(result).toEqual({ ok: false, mismatches: ["address"] });
  });

  it("flags parameters naming another arbiter", async () => {
    const forged = { ...honestParams, arbiterPk: testKey().pubkey };
    const { address } = await deriveContract(forged, operator);
    const result = await verifyDisputeForArbiter(arbiterInput({ params: forged, address }));
    expect(result).toEqual({ ok: false, mismatches: ["arbiterPk"] });
  });

  it("flags an amount or fee that differs from the one shown", async () => {
    const result = await verifyDisputeForArbiter(
      arbiterInput({ expected: { amount: AMOUNT + 1, fee: honestParams.fee + 1 } })
    );
    expect(result).toEqual({ ok: false, mismatches: ["amount", "fee"] });
  });

  it("flags another payment's real contract passed off as this one's", async () => {
    for (const other of [
      { paymentId: "pay_" + "00".repeat(16) },
      { reference: "another-order" },
      { nonce: "ef".repeat(32) },
      { nonce: "" },
    ]) {
      const result = await verifyDisputeForArbiter(arbiterInput(other));
      expect(result).toEqual({ ok: false, mismatches: ["paymentRef"] });
    }
  });

  it("flags malformed parameters without throwing", async () => {
    const result = await verifyDisputeForArbiter(arbiterInput({ params: { amount: "x" } }));
    expect(result).toEqual({ ok: false, mismatches: ["params"] });
  });
});

// A contract change must not break the payments already registered: a payment pins the artifacts
// it was created with, and the browser derives with THAT version's artifacts, taken from its own
// bundled registry (never from the server). An unknown version is blocked.
describe("contract versions", () => {
  const v1 = CONTRACT_VERSIONS.find((v) => v.label === "v1")!;

  it("verifies a payment registered on an older contract version with that version's artifacts", async () => {
    const address = (await deriveContract(honestParams, operator, v1)).address;
    expect(address).not.toBe(honestAddress);
    const result = await verifyPaymentContract(input({ address, contractVersion: v1.id }));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.version.id).toBe(v1.id);
      expect(result.version.buyerOnlyRelease).toBe(false);
      expect(result.derived.address).toBe(address);
    }
  });

  it("verifies the current version, named or not", async () => {
    for (const contractVersion of [CURRENT_VERSION.id, undefined]) {
      const result = await verifyPaymentContract(input({ contractVersion }));
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.version.buyerOnlyRelease).toBe(true);
    }
  });

  it("blocks an unknown version, whatever address the server returns", async () => {
    expect(await mismatches({ contractVersion: "00".repeat(32) })).toEqual(["contractVersion"]);
    expect(await mismatches({ contractVersion: null })).toEqual(["contractVersion"]);
  });

  it("blocks a server that names one version and returns another version's address", async () => {
    // The current address under the first version's label: the browser derives with v1's artifacts.
    expect(await mismatches({ contractVersion: v1.id })).toEqual(["address"]);
    const old = (await deriveContract(honestParams, operator, v1)).address;
    expect(await mismatches({ address: old, contractVersion: CURRENT_VERSION.id })).toEqual([
      "address",
    ]);
  });

  it("verifies an old-version payment for the merchant and the arbiter too", async () => {
    const address = (await deriveContract(honestParams, operator, v1)).address;
    const arbiterResult = await verifyDisputeForArbiter({
      params: honestParams,
      address,
      contractVersion: v1.id,
      paymentId: PAYMENT_ID,
      reference: REFERENCE,
      nonce: NONCE,
      arbiterPubkey: arbiter.pubkey,
      operator,
      expected: { amount: AMOUNT, fee: honestParams.fee },
    });
    expect(arbiterResult.ok).toBe(true);
    const wrong = await verifyDisputeForArbiter({
      params: honestParams,
      address,
      contractVersion: "11".repeat(32),
      paymentId: PAYMENT_ID,
      reference: REFERENCE,
      nonce: NONCE,
      arbiterPubkey: arbiter.pubkey,
      operator,
      expected: { amount: AMOUNT, fee: honestParams.fee },
    });
    expect(wrong).toEqual({ ok: false, mismatches: ["contractVersion"] });
  });
});
