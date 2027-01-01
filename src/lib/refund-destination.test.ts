import { describe, expect, it } from "vitest";
import { bodySha256Hex, canonicalSignedMessage } from "@/lib/auth/signed-envelope";
import type { SignedActionRecord } from "@/lib/auth/verify-signed-action";
import { arkadeAddressForPubkey } from "@/lib/ark/address";
import { OPERATOR } from "@/lib/contract/fixtures";
import { signMessage } from "@/lib/auth/signature";
import { testKey } from "@/test/sign-request";
import { lookUpArkadeAddress, parseRefundInput, signedRefundAddress } from "./refund-destination";

const addressOn = (signerPubkey: string) =>
  arkadeAddressForPubkey(
    testKey().pubkey,
    { signerPubkey, unilateralExitDelay: BigInt(OPERATOR.exitDelay) },
    OPERATOR.network
  );
const mine = addressOn(OPERATOR.signerPubkey);
const elsewhere = addressOn(testKey().pubkey);

describe("parseRefundInput", () => {
  const parse = (text: string, lightning = true) => parseRefundInput(text, OPERATOR, lightning);

  it("takes an Arkade address, also upper case or inside a payment request", () => {
    for (const text of [mine, ` ${mine} `, mine.toUpperCase(), `bitcoin:?ark=${mine}&amount=0.1`]) {
      expect(parse(text)).toEqual({ kind: "arkade", address: mine });
    }
    expect(parse("  ")).toEqual({ kind: "empty" });
  });

  it("refuses another operator's address, a typo and an on-chain address", () => {
    const typo = mine.slice(0, -1) + (mine.endsWith("q") ? "p" : "q");
    for (const text of [elsewhere, typo, "tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx", "ann"]) {
      expect(parse(text).kind).toBe("invalid");
    }
  });

  it("takes a Lightning address only when Lightning is on", () => {
    expect(parse("Ann@Example.com")).toEqual({
      kind: "lightning",
      address: "ann@example.com",
      name: "ann",
      domain: "example.com",
    });
    expect(parse("ann@example.com", false).kind).toBe("invalid");
  });
});

describe("lookUpArkadeAddress", () => {
  const payRequest = {
    tag: "payRequest",
    callback: "https://example.com/cb?x=1",
    minSendable: 1_500,
    maxSendable: 100_000_000,
    paymentOptions: [{ id: "lightning" }, { id: "arkade", type: "arkade" }],
  };
  const destination = { status: "OK", paymentOption: "arkade", paymentDestination: mine };
  const lookUp = async (request: object, answer: object = destination) => {
    const asked: string[] = [];
    const fetchImpl = (async (url: string) => {
      asked.push(url);
      return Response.json(asked.length === 1 ? request : answer);
    }) as unknown as typeof fetch;
    const address = { name: "ann", domain: "example.com" };
    return { found: await lookUpArkadeAddress(address, OPERATOR, fetchImpl), asked };
  };

  it("finds the published address, asking for the smallest amount", async () => {
    expect(await lookUp(payRequest)).toEqual({
      found: mine,
      asked: [
        "https://example.com/.well-known/lnurlp/ann",
        "https://example.com/cb?x=1&amount=2000&paymentOption=arkade",
      ],
    });
  });

  it("does not ask an address that has no Arkade option", async () => {
    const { found, asked } = await lookUp({ ...payRequest, paymentOptions: undefined });
    expect(found).toBeNull();
    expect(asked).toHaveLength(1);
  });

  it("refuses a one-time address, another operator's, another option and an error", async () => {
    for (const change of [
      { verify: "https://example.com/verify/1" },
      { paymentDestination: elsewhere },
      { paymentOption: "onchain" },
      { status: "ERROR" },
    ]) {
      expect((await lookUp(payRequest, { ...destination, ...change })).found).toBeNull();
    }
  });

  it("gives null when the provider cannot be reached", async () => {
    const fetchImpl = (() => Promise.reject(new TypeError("Failed to fetch"))) as typeof fetch;
    expect(
      await lookUpArkadeAddress({ name: "ann", domain: "example.com" }, OPERATOR, fetchImpl)
    ).toBeNull();
  });
});

describe("signedRefundAddress", () => {
  const audience = "https://pay.example";
  const ID = `pay_${"a".repeat(32)}`;
  const buyer = testKey();
  const sign = (key = buyer, paymentId = ID, refund = mine): SignedActionRecord => {
    const body = JSON.stringify({ pubkey: key.pubkey, buyerRefundAddress: refund });
    const envelope = {
      audience,
      method: "POST",
      path: `/api/pay/${paymentId}/contract`,
      ts: 1_800_000_000_000,
      nonce: "ab".repeat(16),
      bodySha256: bodySha256Hex(new TextEncoder().encode(body)),
    };
    const signature = signMessage(canonicalSignedMessage(envelope), key.privateKey);
    return { id: 1, pubkey: key.pubkey, ...envelope, body, signature };
  };
  const read = (action: SignedActionRecord | null) =>
    signedRefundAddress(action, ID, buyer.pubkey, audience);

  it("reads the address the buyer signed for this payment", () => {
    expect(read(sign())).toBe(mine);
  });

  it("refuses a missing record, another key's, another payment's and a changed body", () => {
    expect(read(null)).toBeNull();
    expect(read(sign(testKey()))).toBeNull();
    expect(read(sign(buyer, `pay_${"b".repeat(32)}`))).toBeNull();
    const honest = sign();
    const body = honest.body!.replace(mine, addressOn(OPERATOR.signerPubkey));
    expect(read({ ...honest, body })).toBeNull();
    const bodySha256 = bodySha256Hex(new TextEncoder().encode(body));
    expect(read({ ...honest, body, bodySha256 })).toBeNull();
  });
});
