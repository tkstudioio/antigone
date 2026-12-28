import { describe, expect, it } from "vitest";
import type { CheckoutStorage } from "@/lib/checkout-key";
import {
  hasLightningRecords,
  LocalSwapRepository,
  readForward,
  SwapStorageError,
  writeForward,
} from "@/lib/lightning/store";

const ID = "pay_" + "ab".repeat(16);

function memoryStorage(): CheckoutStorage & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key),
  };
}

type SwapRecord = Parameters<LocalSwapRepository["saveSwapRecord"]>[0];
const record = (id: string, extra: object = {}) =>
  ({ id, family: "rfq", state: "pending", ...extra }) as unknown as SwapRecord;

describe("LocalSwapRepository", () => {
  it("round-trips a record under ln:<id>", async () => {
    const storage = memoryStorage();
    await new LocalSwapRepository(ID, storage).saveSwapRecord(record("a", { n: 1 }));
    expect([...storage.map.keys()]).toEqual([`ln:${ID}`]);
    expect(await new LocalSwapRepository(ID, storage).getSwapRecord("a")).toEqual(
      record("a", { n: 1 })
    );
    expect(hasLightningRecords(ID, storage)).toBe(true);
    expect(hasLightningRecords("pay_other", storage)).toBe(false);
  });

  it("creates a record only once", async () => {
    const repo = new LocalSwapRepository(ID, memoryStorage());
    expect(await repo.createSwapRecordIfAbsent(record("a", { n: 1 }))).toBe(true);
    expect(await repo.createSwapRecordIfAbsent(record("a", { n: 2 }))).toBe(false);
    expect(await repo.getSwapRecord("a")).toEqual(record("a", { n: 1 }));
  });

  it("claims the funding only once", async () => {
    const repo = new LocalSwapRepository(ID, memoryStorage());
    await repo.saveSwapRecord(record("a", { fundingSend: "unsent" }));
    expect(await repo.claimSwapFunding("a")).toBe(true);
    expect(await repo.claimSwapFunding("a")).toBe(false);
    expect(await repo.claimSwapFunding("missing")).toBe(false);
  });

  it("pages records by id", async () => {
    const repo = new LocalSwapRepository(ID, memoryStorage());
    for (const id of ["b", "c", "a"]) await repo.saveSwapRecord(record(id));
    const first = await repo.getSwapRecordsPage({ limit: 2 });
    expect(first.items.map((r) => r.id)).toEqual(["a", "b"]);
    const second = await repo.getSwapRecordsPage({ limit: 2, after: first.nextCursor });
    expect(second.items.map((r) => r.id)).toEqual(["c"]);
    expect(second.nextCursor).toBeUndefined();
  });

  it("sees the writes of another instance on the same payment", async () => {
    const storage = memoryStorage();
    const one = new LocalSwapRepository(ID, storage);
    const two = new LocalSwapRepository(ID, storage);
    await one.saveSwapRecord(record("a"));
    await two.saveSwapRecord(record("b"));
    expect((await one.getSwapRecordsPage({ limit: 10 })).items).toHaveLength(2);
    await two.removeSwapRecord("a");
    expect(await one.getSwapRecord("a")).toBeUndefined();
  });

  it("keeps the forward on clear()", async () => {
    const storage = memoryStorage();
    const repo = new LocalSwapRepository(ID, storage);
    await repo.saveSwapRecord(record("a"));
    expect(writeForward(ID, { txid: "t", at: 1 }, storage)).toBe(true);
    await repo.saveSwapRecord(record("b"));
    await repo.clear();
    expect(await repo.getSwapRecord("a")).toBeUndefined();
    expect(readForward(ID, storage)).toEqual({ txid: "t", at: 1 });
  });

  it("rejects a write that cannot be stored", async () => {
    const storage: CheckoutStorage = {
      ...memoryStorage(),
      setItem: () => {
        throw new Error("quota");
      },
    };
    const repo = new LocalSwapRepository(ID, storage);
    await expect(repo.saveSwapRecord(record("a"))).rejects.toThrow(SwapStorageError);
    await expect(repo.createSwapRecordIfAbsent(record("a"))).rejects.toThrow(SwapStorageError);
    expect(writeForward(ID, { txid: "t", at: 1 }, storage)).toBe(false);
    await expect(new LocalSwapRepository(ID, null).saveSwapRecord(record("a"))).rejects.toThrow();
  });

  it("never overwrites an unreadable value", async () => {
    const storage = memoryStorage();
    storage.map.set(`ln:${ID}`, "{broken");
    await expect(
      new LocalSwapRepository(ID, storage).saveSwapRecord(record("a"))
    ).rejects.toThrow();
    expect(storage.map.get(`ln:${ID}`)).toBe("{broken");
    expect(readForward(ID, storage)).toBeNull();
    expect(hasLightningRecords(ID, storage)).toBe(false);
  });
});
