import { describe, expect, it } from "vitest";
import { parseDestination } from "@/lib/ark/payment-uri";
import { receiveValue } from "./receive-uri";

const addresses = { offchainAddress: "tark1abc", boardingAddress: "tb1xyz" };

describe("receiveValue", () => {
  it("is a plain address for the single-network modes", () => {
    expect(receiveValue("instant", addresses)).toBe("tark1abc");
    expect(receiveValue("bitcoin", addresses)).toBe("tb1xyz");
  });

  it("is a BIP21 URI with both addresses for any wallet", () => {
    expect(receiveValue("any", addresses)).toBe("bitcoin:tb1xyz?ark=tark1abc");
  });

  it("adds the amount in BTC, exactly", () => {
    expect(receiveValue("any", addresses, 100_000)).toBe(
      "bitcoin:tb1xyz?ark=tark1abc&amount=0.001"
    );
    expect(receiveValue("instant", addresses, 1)).toBe("bitcoin:?ark=tark1abc&amount=0.00000001");
    expect(receiveValue("bitcoin", addresses, 5)).toBe("bitcoin:tb1xyz?amount=0.00000005");
  });

  it("ignores an empty or invalid amount", () => {
    expect(receiveValue("instant", addresses, 0)).toBe("tark1abc");
    expect(receiveValue("instant", addresses, undefined)).toBe("tark1abc");
  });

  it("round-trips through the send parser", () => {
    expect(parseDestination(receiveValue("any", addresses, 1000))).toMatchObject({
      arkAddress: "tark1abc",
      onchainAddress: "tb1xyz",
      amount: 1000,
    });
    expect(parseDestination(receiveValue("instant", addresses, 1000))).toMatchObject({
      arkAddress: "tark1abc",
      amount: 1000,
    });
  });
});
