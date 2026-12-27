import { describe, expect, it } from "vitest";
import { resolveDestination, type DestinationContext } from "./destination";

const ctx: DestinationContext = {
  ownPubkey: "02aa",
  ownAddresses: { offchain: "tark1own", boarding: "tb1own" },
  accounts: [
    { pubkey: "02aa", username: "Me", address: "tark1own" },
    { pubkey: "02bb", username: "Shop", address: "tark1shop" },
  ],
};

describe("resolveDestination", () => {
  it("rejects what is not an address", () => {
    expect(resolveDestination("nope", ctx)).toBeNull();
    expect(resolveDestination("", ctx)).toBeNull();
  });

  it("recognises this wallet's own Arkade address as pointless", () => {
    expect(resolveDestination("tark1own", ctx)).toMatchObject({
      kind: "self",
      pointless: true,
      chip: "Your own address",
      relation: "Between your wallets",
    });
  });

  it("recognises the own on-chain address as a send between own addresses", () => {
    expect(resolveDestination("tb1own", ctx)).toMatchObject({
      kind: "self",
      route: "onchain",
      pointless: false,
    });
  });

  it("recognises another account of this device by name", () => {
    expect(resolveDestination("tark1shop", ctx)).toMatchObject({
      kind: "self",
      toAccountPubkey: "02bb",
      toAccountName: "Shop",
      chip: "Your account Shop on this device",
      pointless: false,
    });
  });

  it("labels any other Arkade address as an external wallet", () => {
    expect(resolveDestination("tark1other", ctx)).toMatchObject({
      kind: "external",
      route: "arkade",
      chip: "External wallet",
      relation: "To an external wallet",
    });
  });

  it("labels an on-chain address, and takes the Arkade part of a BIP21 URI", () => {
    expect(resolveDestination("tb1xyz", ctx)).toMatchObject({ kind: "onchain", route: "onchain" });
    expect(resolveDestination("bitcoin:tb1xyz?ark=tark1shop&amount=0.00001", ctx)).toMatchObject({
      kind: "self",
      address: "tark1shop",
      uriAmount: 1000,
    });
  });

  it("takes the on-chain part of a BIP21 URI when asked, if there is one", () => {
    expect(
      resolveDestination("bitcoin:tb1xyz?ark=tark1shop&amount=0.00001", ctx, "onchain")
    ).toMatchObject({ kind: "onchain", route: "onchain", address: "tb1xyz", uriAmount: 1000 });
    expect(resolveDestination("tark1shop", ctx, "onchain")).toMatchObject({ route: "arkade" });
  });
});
