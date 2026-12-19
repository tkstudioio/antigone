import type { Wallet } from "@arkade-os/sdk";
import { describe, expect, it, vi } from "vitest";
import { sendFromWallet } from "./send";

const fake = () => {
  const send = vi.fn().mockResolvedValue("txid");
  return { wallet: { send } as unknown as Wallet, send };
};

describe("sendFromWallet", () => {
  it("sends to an Arkade address off-chain", async () => {
    const { wallet, send } = fake();
    const txid = await sendFromWallet(wallet, { destination: " tark1abc ", amount: 500 });
    expect(send).toHaveBeenCalledWith({ address: "tark1abc", amount: 500 });
    expect(txid).toBe("txid");
  });

  it("prefers the amount carried by a BIP21 URI", async () => {
    const { wallet, send } = fake();
    await sendFromWallet(wallet, {
      destination: "bitcoin:?ark=tark1abc&amount=0.00001",
      amount: 500,
    });
    expect(send).toHaveBeenCalledWith({ address: "tark1abc", amount: 1000 });
  });

  it("refuses an unknown destination and a bad amount", async () => {
    const { wallet, send } = fake();
    await expect(sendFromWallet(wallet, { destination: "nope", amount: 5 })).rejects.toThrow(
      "Address not recognized"
    );
    await expect(sendFromWallet(wallet, { destination: "tark1abc", amount: 0 })).rejects.toThrow(
      "Enter an amount in sats"
    );
    expect(send).not.toHaveBeenCalled();
  });
});
