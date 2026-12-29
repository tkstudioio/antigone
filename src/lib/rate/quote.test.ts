import { secp256k1 } from "@noble/curves/secp256k1.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import fixtures from "./__fixtures__/dia-quotes.json";
import { RATE_SIGNERS, quoteDigest, signersInUse, verifyQuote, type SignedQuote } from "./quote";

const quotes = fixtures as SignedQuote[];
const quote = quotes[0];

const testKey = secp256k1.utils.randomSecretKey();
const testPubkey = bytesToHex(secp256k1.getPublicKey(testKey));
const sign = (unsigned: SignedQuote): SignedQuote => ({
  ...unsigned,
  signature: bytesToHex(secp256k1.sign(quoteDigest(unsigned), testKey, { prehash: false })),
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("verifyQuote", () => {
  it("accepts the real quotes of both keys and both symbols", () => {
    expect(quotes.every((q) => verifyQuote(q, q.timestamp))).toBe(true);
    for (const signer of RATE_SIGNERS) {
      const signed = quotes.filter((q) => verifyQuote(q, q.timestamp, [signer]));
      expect(signed.map((q) => q.symbol).sort()).toEqual(["BTC/USD", "EUR/USD"]);
    }
  });

  it.each<[string, Partial<SignedQuote>]>([
    ["price", { price: String(BigInt(quote.price) + BigInt(1)) }],
    ["symbol", { symbol: "EUR/USD" }],
    ["timestamp", { timestamp: quote.timestamp + 1 }],
    ["nonce", { nonce: String(BigInt(quote.nonce) + BigInt(1)) }],
    ["expiry", { expiry: quote.expiry + 1 }],
    [
      "signature",
      { signature: (quote.signature[0] === "0" ? "1" : "0") + quote.signature.slice(1) },
    ],
  ])("refuses an altered %s", (_name, change) => {
    expect(verifyQuote({ ...quote, ...change }, quote.timestamp)).toBe(false);
  });

  it("refuses a signer outside the list", () => {
    expect(verifyQuote(quote, quote.timestamp, [])).toBe(false);
    expect(verifyQuote(quote, quote.timestamp, [{ pubkey: testPubkey }])).toBe(false);
  });

  it("accepts a signer only before its end date", () => {
    const signed = sign(quote);
    const until = [{ pubkey: testPubkey, validUntil: 2_000 }];
    expect(verifyQuote(signed, 1_999, until)).toBe(true);
    expect(verifyQuote(signed, 2_000, until)).toBe(false);
  });

  it("goes on to the next signer when one key of the list is unusable", () => {
    expect(verifyQuote(sign(quote), 0, [{ pubkey: "zz" }, { pubkey: testPubkey }])).toBe(true);
  });

  it("refuses a validly signed quote with no price or one that expires before its time", () => {
    const signers = [{ pubkey: testPubkey }];
    expect(verifyQuote(sign({ ...quote, price: "0" }), 0, signers)).toBe(false);
    expect(verifyQuote(sign({ ...quote, expiry: quote.timestamp }), 0, signers)).toBe(true);
    expect(verifyQuote(sign({ ...quote, expiry: quote.timestamp - 1 }), 0, signers)).toBe(false);
  });

  it.each<[string, unknown]>([
    ["null", null],
    ["a price that is no integer", { ...quote, price: "1.5" }],
    ["a negative price", { ...quote, price: "-1" }],
    ["a price over uint256", { ...quote, price: String(BigInt(1) << BigInt(256)) }],
    ["an empty nonce", { ...quote, nonce: "" }],
    ["a fractional timestamp", { ...quote, timestamp: 1.5 }],
    ["a short signature", { ...quote, signature: quote.signature.slice(2) }],
    ["a 65 byte signature", { ...quote, signature: `${quote.signature}1c` }],
    ["an unknown symbol", { ...quote, symbol: "GBP/USD" }],
  ])("answers false, without throwing, for %s", (_name, bad) => {
    expect(verifyQuote(bad as SignedQuote, quote.timestamp)).toBe(false);
  });
});

describe("signersInUse", () => {
  it("adds the test key outside production only", () => {
    vi.stubEnv("NEXT_PUBLIC_TEST_RATE_SIGNER", testPubkey);
    expect(signersInUse().map((s) => s.pubkey)).toContain(testPubkey);
    expect(verifyQuote(sign(quote), quote.timestamp)).toBe(true);

    vi.stubEnv("NODE_ENV", "production");
    expect(signersInUse()).toEqual(RATE_SIGNERS);
    expect(verifyQuote(sign(quote), quote.timestamp)).toBe(false);
  });

  it("is the pinned list when no test key is set", () => {
    vi.stubEnv("NEXT_PUBLIC_TEST_RATE_SIGNER", "");
    expect(signersInUse()).toEqual(RATE_SIGNERS);
  });
});
