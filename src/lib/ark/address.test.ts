import { ArkAddress } from "@arkade-os/sdk";
import { describe, expect, it } from "vitest";
import { addressToScript, isArkadeAddress, isOnOperator } from "@/lib/ark/address";

const server = new Uint8Array(32).fill(2);
const taproot = new Uint8Array(32).fill(3);
const testnet = new ArkAddress(server, taproot, "tark").encode();
const mainnet = new ArkAddress(server, taproot, "ark").encode();

describe("isArkadeAddress", () => {
  it("accepts a mutinynet Arkade address", () => {
    expect(isArkadeAddress(testnet)).toBe(true);
  });

  it("rejects a mainnet Arkade address while the network is mutinynet", () => {
    expect(isArkadeAddress(mainnet)).toBe(false);
    expect(isArkadeAddress(mainnet, "bitcoin")).toBe(true);
  });

  it("rejects an address with a version other than 0", () => {
    expect(isArkadeAddress(new ArkAddress(server, taproot, "tark", 1).encode())).toBe(false);
  });

  it("rejects an onchain address and garbage", () => {
    expect(isArkadeAddress("tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx")).toBe(false);
    expect(isArkadeAddress("bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4", "bitcoin")).toBe(false);
    expect(isArkadeAddress("not-an-address")).toBe(false);
    expect(isArkadeAddress("")).toBe(false);
  });
});

describe("isOnOperator", () => {
  // `server` is an x-only key; the operator reports it compressed.
  const signer = `02${"02".repeat(32)}`;

  it("accepts an address whose server key is the operator's signer key", () => {
    expect(isOnOperator(testnet, signer)).toBe(true);
    expect(isOnOperator(testnet, signer.toUpperCase())).toBe(true);
  });

  it("rejects another operator's address, another network, or a bad signer key", () => {
    expect(isOnOperator(testnet, `02${"04".repeat(32)}`)).toBe(false);
    expect(isOnOperator(mainnet, signer)).toBe(false);
    expect(isOnOperator(testnet, "02" + "02".repeat(31))).toBe(false);
    expect(isOnOperator("garbage", signer)).toBe(false);
  });
});

describe("addressToScript", () => {
  it("returns the hex pkScript (OP_1 <taproot key>)", () => {
    expect(addressToScript(testnet)).toBe(`5120${"03".repeat(32)}`);
  });
});
