import { ArkAddress } from "@arkade-os/sdk";
import { hex } from "@scure/base";
import { describe, expect, it, vi } from "vitest";
import { PAYMENT_PARAMS } from "@/lib/contract/fixtures";
import type { PaymentEvent } from "./sign";
import { COIN_LIFETIME_MS, verifyPaymentCoin, type EvidenceCoin } from "./verify-coin";

const address = new ArkAddress(new Uint8Array(32).fill(2), new Uint8Array(32).fill(3), "tark");
const script = hex.encode(address.pkScript);
const now = new Date("2026-12-20T12:00:00.000Z");
const HOUR = 3_600_000;
const { amount } = PAYMENT_PARAMS;

const event = (data: Partial<PaymentEvent["data"]> = {}) =>
  ({
    type: "payment.paid",
    data: { contractAddress: address.encode(), params: PAYMENT_PARAMS, amount, ...data },
  }) as PaymentEvent;

const coin = (overrides: Partial<EvidenceCoin> = {}): EvidenceCoin => ({
  txid: "aa".repeat(32),
  vout: 0,
  value: amount,
  script,
  expiresAt: new Date(now.getTime() + 24 * HOUR),
  ...overrides,
});

function check(coins: EvidenceCoin[], e = event()) {
  const getVtxos = vi.fn(async () => ({ vtxos: coins }));
  const result = verifyPaymentCoin(e, { indexerUrl: "", indexer: { getVtxos }, now });
  return { result, getVtxos };
}

describe("verifyPaymentCoin", () => {
  it("finds the unspent coin with the whole amount at the contract's script", async () => {
    const { result, getVtxos } = check([coin({ value: 1, vout: 1 }), coin({ value: amount + 5 })]);
    expect(await result).toEqual({
      ok: true,
      coin: { outpoint: `${"aa".repeat(32)}:0`, value: amount + 5 },
    });
    expect(getVtxos).toHaveBeenCalledWith({ scripts: [script] });
  });

  it("refuses a payment.paid nobody paid (a forged event with a real contract)", async () => {
    expect(await check([]).result).toEqual({ ok: false, reason: "no-coin" });
    // An indexer answer about another script is not evidence.
    expect(await check([coin({ script: PAYMENT_PARAMS.feeScript })]).result).toEqual({
      ok: false,
      reason: "no-coin",
    });
  });

  it("does not add coins up", async () => {
    const half = coin({ value: Math.ceil(amount / 2) });
    expect(await check([half, { ...half, vout: 1 }]).result).toEqual({
      ok: false,
      reason: "underfunded",
    });
  });

  it("refuses a coin that cannot be counted on", async () => {
    for (const bad of [
      { isSwept: true },
      { isUnrolled: true },
      { assets: [{}] },
      { expiresAt: undefined },
      { expiresAt: new Date(now.getTime() + COIN_LIFETIME_MS - 1) },
    ]) {
      expect(await check([coin(bad)]).result).toEqual({ ok: false, reason: "unsafe" });
    }
  });

  it("tells a coin that has moved on, and accepts its renewal", async () => {
    const renewed = coin({ settledBy: "cc".repeat(32) });
    for (const spent of [renewed, coin({ isSpent: true }), coin({ arkTxId: "dd".repeat(32) })]) {
      expect(await check([spent]).result).toEqual({ ok: false, reason: "spent" });
    }
    expect(await check([renewed, coin({ txid: "bb".repeat(32) })]).result).toMatchObject({
      ok: true,
      coin: { outpoint: `${"bb".repeat(32)}:0` },
    });
  });

  it("throws, proving nothing, without a contract, an indexer or an answer", async () => {
    await expect(check([], event({ contractAddress: null, params: null })).result).rejects.toThrow(
      /no contract/
    );
    await expect(verifyPaymentCoin(event(), { indexerUrl: "" })).rejects.toThrow(/indexerUrl/);
    const down = { getVtxos: () => Promise.reject(new Error("down")) };
    await expect(verifyPaymentCoin(event(), { indexerUrl: "", indexer: down })).rejects.toThrow(
      /down/
    );
  });
});
