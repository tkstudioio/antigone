import { ArkAddress } from "@arkade-os/sdk";
import { hex } from "@scure/base";
import { describe, expect, it } from "vitest";
import {
  addressToScript,
  arkadeAddressForPubkey,
  isArkadeAddress,
  isOnOperator,
} from "@/lib/ark/address";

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

describe("arkadeAddressForPubkey", () => {
  // Real secp256k1 points (the script tweak needs valid keys): key 1 = G, key 2 = 2G.
  const userPubkey = "0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798";
  const otherPubkey = "02c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5";
  const signerPubkey = "03c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5";
  const info = { signerPubkey, unilateralExitDelay: BigInt(605184) };

  it("derives a mutinynet Arkade address controlled by the given key", () => {
    const address = arkadeAddressForPubkey(userPubkey, info);
    expect(isArkadeAddress(address)).toBe(true);
    const decoded = ArkAddress.decode(address);
    expect(decoded.hrp).toBe("tark");
    expect(hex.encode(decoded.serverPubKey)).toBe(signerPubkey.slice(2));
  });

  it("is deterministic and depends on the key and on the operator", () => {
    const address = arkadeAddressForPubkey(userPubkey, info);
    expect(arkadeAddressForPubkey(userPubkey, info)).toBe(address);
    expect(arkadeAddressForPubkey(otherPubkey, info)).not.toBe(address);
    expect(
      arkadeAddressForPubkey(userPubkey, { ...info, unilateralExitDelay: BigInt(144) })
    ).not.toBe(address);
  });
});
