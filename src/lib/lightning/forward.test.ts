import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { VerifiedPayment } from "@/lib/contract/verify";
import { forwardToContract } from "@/lib/lightning/forward";
import { readForward, writeForward } from "@/lib/lightning/store";

const ID = "pay_" + "ab".repeat(16);
const verified = {
  address: "tark1verified",
  derived: { script: "5120aa" },
  params: { amount: 1000, maxRenewFee: 2, claimAt: 100_000 },
} as unknown as VerifiedPayment;

type Input = Parameters<typeof forwardToContract>[0];
type Coins = Awaited<ReturnType<NonNullable<Input["readCoins"]>>>;

function setup({ balance = 1000, coins = [] as number[] } = {}) {
  const send = vi.fn(async () => "txid1");
  const readCoins = vi.fn(
    async () => coins.map((value, vout) => ({ txid: "c", vout, value })) as unknown as Coins
  );
  const run = (o: Partial<Input> = {}) =>
    forwardToContract({
      wallet: { send, getBalance: async () => ({ available: balance }) as never },
      paymentId: ID,
      verified,
      view: { status: "awaiting_payment", contract: {} as never, paidAmount: null },
      nowSec: 1000,
      dust: 330,
      readCoins,
      ...o,
    });
  return { send, readCoins, run };
}

beforeEach(() => {
  const map = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("forwardToContract", () => {
  it("sends to the verified address, once", async () => {
    const { send, readCoins, run } = setup();
    expect(await run()).toEqual({ kind: "sent", txid: "txid1" });
    expect(readCoins).toHaveBeenCalledWith("5120aa");
    expect(send).toHaveBeenCalledWith({ address: "tark1verified", amount: 1000 });
    expect(readForward(ID)?.txid).toBe("txid1");
    expect(await run()).toEqual({ kind: "refused", reason: "already-forwarded" });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("sends sub-dust change with the payment", async () => {
    const { send, run } = setup({ balance: 1100 });
    await run();
    expect(send).toHaveBeenCalledWith({ address: "tark1verified", amount: 1100 });
  });

  it("refuses without sending", async () => {
    const funded = setup({ coins: [1000] });
    expect(await funded.run()).toEqual({ kind: "refused", reason: "already-funded" });
    const poor = setup({ balance: 999 });
    expect(await poor.run()).toEqual({ kind: "refused", reason: "insufficient" });
    const paid = setup();
    const view = { status: "paid", contract: {} as never, paidAmount: null };
    expect(await paid.run({ view })).toEqual({ kind: "refused", reason: "status" });
    const late = setup();
    expect(await late.run({ nowSec: 99_000 })).toEqual({ kind: "refused", reason: "claim-soon" });
    const done = setup();
    writeForward(ID, { txid: "old", at: 1 });
    expect(await done.run()).toEqual({ kind: "refused", reason: "already-forwarded" });
    for (const each of [funded, poor, paid, late, done]) {
      expect(each.send).not.toHaveBeenCalled();
    }
  });

  it("an unfunded coin at the contract does not block", async () => {
    const { run } = setup({ coins: [100] });
    expect((await run()).kind).toBe("sent");
  });

  it("does not send when the indexer cannot be read", async () => {
    const { send, run } = setup();
    const readCoins = async () => {
      throw new Error("indexer down");
    };
    await expect(run({ readCoins })).rejects.toThrow("indexer down");
    expect(send).not.toHaveBeenCalled();
  });
});
