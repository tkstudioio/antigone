import { collectContracts, InMemoryContractRepository, type Contract } from "@arkade-os/sdk";
import { rfqRecordOf } from "@arkade-os/swap/advanced";
import {
  LockupContractMissing,
  RfqSwapManager,
  SWAP_LOCKUP_CONTRACT_KIND,
} from "@arkade-os/swap/protocol";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { CheckoutStorage } from "@/lib/checkout-key";
import { SwapContractRepository } from "@/lib/lightning/contracts";
import { LocalSwapRepository } from "@/lib/lightning/store";
// A receive of 700 sats and a send, as the package wrote them on mutinynet (a throwaway key, never
// paid; the preimage salt is blanked).
import swaps from "./__fixtures__/swaps.json";

const ID = "pay_" + "ab".repeat(16);
const KEY = `ln:${ID}:contracts`;
type SwapRecord = Parameters<LocalSwapRepository["saveSwapRecord"]>[0];
const records = swaps.records as unknown as Extract<SwapRecord, { family: "rfq" }>[];
const lockups = swaps.contracts as unknown as Contract[];
const [receive, send] = records;

function memoryStorage(): CheckoutStorage & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key),
  };
}

const all = (repository: InMemoryContractRepository) => collectContracts(repository);
const scripts = async (repository: InMemoryContractRepository) =>
  (await all(repository)).map((contract) => contract.script).sort();

let storage: ReturnType<typeof memoryStorage>;
beforeEach(() => {
  storage = memoryStorage();
});

describe("SwapContractRepository", () => {
  it("knows the lockups of the installed swap package", () => {
    for (const lockup of lockups) expect(lockup.metadata?.kind).toBe(SWAP_LOCKUP_CONTRACT_KIND);
  });

  it("gives the covenants of the swaps to the next page", async () => {
    const first = new SwapContractRepository(ID, storage);
    for (const lockup of lockups) await first.saveContract(lockup);
    const next = new SwapContractRepository(ID, storage);
    expect(await scripts(next)).toEqual(lockups.map((lockup) => lockup.script).sort());
    expect(await all(new SwapContractRepository("pay_other", storage))).toEqual([]);
  });

  it("stores nothing but the covenants, and no secret in them", async () => {
    const own = { ...lockups[0], type: "default", script: "5120aa", metadata: undefined };
    const repository = new SwapContractRepository(ID, storage);
    await repository.saveContract(own);
    expect(storage.map.size).toBe(0);
    expect(await scripts(repository)).toEqual(["5120aa"]);

    await repository.saveContract(lockups[0]);
    const salt = "5a17".repeat(16);
    const hashlock = { ...(receive.profile as object as { hashlock: object }).hashlock };
    const secret = { ...receive, profile: { ...receive.profile, hashlock: { ...hashlock, preimageSaltHex: salt } } }; // prettier-ignore
    await new LocalSwapRepository(ID, storage).saveSwapRecord(secret as typeof receive);
    expect(storage.map.get(`ln:${ID}`)).toContain(salt);
    const stored = storage.map.get(KEY)!;
    expect(stored).not.toContain(salt);
    expect(stored).not.toContain("5120aa");
    // The two keys and scripts are public, the preimage only as its hash.
    const [{ params }] = JSON.parse(stored) as { params: { args: string } }[];
    expect(Object.keys(JSON.parse(params.args) as object)).toEqual([
      "sender",
      "receiver",
      "operatorKey",
      "preimageHash",
      "refundLocktime",
      "claimDelay",
      "jointRefundDelay",
      "soloRefundDelay",
      "senderScript",
      "receiverScript",
      "minClaimSat",
      "claimFeeCapSat",
      "asset.txid",
      "asset.gidx",
      "minAssetAmount",
    ]);
  });

  it("keeps the covenants another tab stored", async () => {
    const one = new SwapContractRepository(ID, storage);
    const two = new SwapContractRepository(ID, storage);
    await one.saveContract(lockups[0]);
    await two.saveContract(lockups[1]);
    await one.saveContract(lockups[0]);
    expect(await all(new SwapContractRepository(ID, storage))).toHaveLength(2);
    expect(await all(one)).toHaveLength(2);
  });

  it("refuses a covenant it cannot store, and never overwrites what it cannot read", async () => {
    const full = { ...storage, setItem: () => { throw new Error("full"); } }; // prettier-ignore
    for (const broken of [null, full]) {
      const repository = new SwapContractRepository(ID, broken);
      await expect(repository.saveContract(lockups[0])).rejects.toThrow();
      expect(await all(repository)).toEqual([]);
    }
    storage.map.set(KEY, "{broken");
    await expect(
      new SwapContractRepository(ID, storage).saveContract(lockups[0])
    ).rejects.toThrow();
    expect(storage.map.get(KEY)).toBe("{broken");
  });

  it("opens the wallet whatever is stored, and overwrites none of it", async () => {
    for (const stored of ["null", "{}", '"x"', "[null]", "[{}]", "{broken"]) {
      storage.map.set(KEY, stored);
      const repository = new SwapContractRepository(ID, storage);
      expect(await all(repository)).toEqual([]);
      await repository.saveContract({ ...lockups[0], metadata: undefined });
      expect(storage.map.get(KEY)).toBe(stored);
    }
    storage.map.set(KEY, "{}");
    await expect(
      new SwapContractRepository(ID, storage).saveContract(lockups[0])
    ).rejects.toThrow();
    storage.map.set(KEY, "[null]");
    await new SwapContractRepository(ID, storage).saveContract(lockups[0]);
    expect(JSON.parse(storage.map.get(KEY)!)).toEqual([null, lockups[0]]);
  });
});

/** The package's own swap manager after a reload: the stored records, over `contracts`. */
async function reopened(contracts: InMemoryContractRepository, nowSec: number) {
  const coin = { txid: "cc".repeat(32), vout: 0, value: 2000, isSpent: false, isUnrolled: false };
  const vtxos = [{ ...coin, isSwept: false, virtualStatus: { state: "preconfirmed" } }];
  const find = async (filter?: { script?: string | string[] }) =>
    (await all(contracts)).filter((contract) => contract.script === filter?.script);
  const saved: Record<string, unknown> = {};
  const deps = {
    indexer: { getVtxos: async () => ({ vtxos }), getVirtualTxs: async () => ({ txs: [] }) },
    contracts: {
      getContracts: find,
      getContractsWithVtxos: async (filter: { script: string }) =>
        (await find(filter)).map((contract) => ({ contract, vtxos })),
      onContractEvent: () => () => {},
      setContractWatchState: async () => {},
      createContract: async (contract: Contract) => contract,
    },
    repository: {
      getRfqSwapsPage: async (filter: { state?: string }) => ({
        items: records.map(rfqRecordOf).filter((r) => !filter.state || r.state === filter.state),
      }),
      getRfqSwap: async (id: string) => records.map(rfqRecordOf).find((r) => r.rfqId === id),
      saveRfqSwap: async (r: { rfqId: string; state: string }) => void (saved[r.rfqId] = r.state),
      removeRfqSwap: async () => {},
    },
  };
  const manager = new RfqSwapManager(
    deps as unknown as ConstructorParameters<typeof RfqSwapManager>[0],
    { now: () => nowSec }
  );
  const claimLockup = vi.fn(async () => ({ txid: "dd".repeat(32), amount: 2000 }));
  const refundArkade = vi.fn(async () => ({ txid: "ee".repeat(32) }));
  manager.setCallbacks({ claimLockup, refundArkade } as unknown as Parameters<
    typeof manager.setCallbacks
  >[0]);
  const result = await manager.restoreFromRepository();
  await manager.poll();
  return { ...result, claimLockup, refundArkade, saved };
}

describe("a swap after a reload", () => {
  const before = Math.min(receive.refundLocktime, send.refundLocktime) - 60;
  const after = send.refundLocktime + 60;

  async function kept() {
    const page = new SwapContractRepository(ID, storage);
    for (const lockup of lockups) await page.saveContract(lockup);
    return new SwapContractRepository(ID, storage);
  }

  it("is lost with a contract store that only lives in memory", async () => {
    const page = await reopened(new InMemoryContractRepository(), before);
    expect(page.restored).toEqual([]);
    expect(page.failed.map((f) => f.error)).toEqual([
      expect.any(LockupContractMissing),
      expect.any(LockupContractMissing),
    ]);
    expect(page.claimLockup).not.toHaveBeenCalled();
  });

  it("claims a paid receive", async () => {
    const page = await reopened(await kept(), before);
    expect(page.failed).toEqual([]);
    expect(page.restored).toHaveLength(2);
    expect(page.claimLockup).toHaveBeenCalledOnce();
    expect(page.refundArkade).not.toHaveBeenCalled();
    expect(page.saved[receive.rfqId]).toBe("claimed");
  });

  it("takes back a send that never completed", async () => {
    const page = await reopened(await kept(), after);
    expect(page.refundArkade).toHaveBeenCalledOnce();
    expect(page.saved[send.rfqId]).toBe("refunded");
  });
});
