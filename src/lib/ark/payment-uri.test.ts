import { describe, expect, it } from "vitest";

import { normalizeScanned, parseDestination } from "./payment-uri";

describe("parseDestination", () => {
  it("recognizes Arkade and on-chain addresses", () => {
    expect(parseDestination(" tark1abc ")).toEqual({ type: "ark", arkAddress: "tark1abc" });
    expect(parseDestination("tb1qxyz")).toEqual({ type: "onchain", onchainAddress: "tb1qxyz" });
  });

  it("parses a BIP21 URI with an Ark address and an amount in sats", () => {
    expect(parseDestination("bitcoin:tb1qxyz?ark=tark1abc&amount=0.0001")).toEqual({
      type: "bip21",
      onchainAddress: "tb1qxyz",
      arkAddress: "tark1abc",
      amount: 10_000,
    });
  });

  it("drops a nonsense amount and refuses an empty URI", () => {
    expect(parseDestination("bitcoin:tb1qxyz?amount=abc")?.amount).toBeUndefined();
    expect(parseDestination("bitcoin:")).toBeNull();
  });

  it("refuses Lightning invoices and garbage", () => {
    expect(parseDestination("lnbc1u1p...")).toBeNull();
    expect(parseDestination("hello")).toBeNull();
    expect(parseDestination("   ")).toBeNull();
  });
});

describe("normalizeScanned", () => {
  it("lower-cases an all-upper-case QR payload", () => {
    expect(normalizeScanned("BITCOIN:TB1QXYZ")).toBe("bitcoin:tb1qxyz");
    expect(normalizeScanned("tark1abc")).toBe("tark1abc");
  });
});
