// Swap records of one payment under `ln:<paymentId>` in localStorage. Nothing here imports
// `@arkade-os/swap` at runtime, so reading it does not load the swap package.
//
// ponytail: localStorage read-modify-write, not atomic across tabs at the storage level; move to
// IndexedDbAssetSwapRepository if multi-tab races matter.
import { assertPageRequest, pageResult, type PageRequest, type PageResult } from "@arkade-os/sdk";
import type { AssetSwapRepository } from "@arkade-os/swap";

import { defaultCheckoutStorage, type CheckoutStorage } from "@/lib/checkout-key";

type AssetSwap = Parameters<AssetSwapRepository["saveSwap"]>[0];
type RfqSwapRecord = Parameters<AssetSwapRepository["saveRfqSwap"]>[0];
type RfqFilter = Parameters<AssetSwapRepository["getRfqSwapsPage"]>[0];
type RfqCursor = { updatedAt: number; rfqId: string };
type SwapRecord = Parameters<AssetSwapRepository["saveSwapRecord"]>[0];
type MarketsEntry = Parameters<AssetSwapRepository["saveCachedMarkets"]>[2];

export type Forward = { txid: string; at: number };

type Stored = {
  records: SwapRecord[];
  rfqSwaps: RfqSwapRecord[];
  swaps: AssetSwap[];
  forward?: Forward;
};

const storageKey = (paymentId: string) => `ln:${paymentId}`;

/** The browser's storage failed. A swap that cannot be stored is not started. */
export class SwapStorageError extends Error {
  constructor(cause?: unknown) {
    super("This browser could not save or read the Lightning payment", { cause });
    this.name = "SwapStorageError";
  }
}

/** Throws when the storage is unavailable or unreadable: a write must never start from a guess. */
export function readJson(key: string, storage: CheckoutStorage | null): unknown {
  if (!storage) throw new SwapStorageError();
  try {
    return JSON.parse(storage.getItem(key) ?? "null");
  } catch (error) {
    throw new SwapStorageError(error);
  }
}

export function writeJson(key: string, storage: CheckoutStorage | null, value: unknown): void {
  if (!storage) throw new SwapStorageError();
  try {
    storage.setItem(key, JSON.stringify(value));
  } catch (error) {
    throw new SwapStorageError(error);
  }
}

function load(paymentId: string, storage: CheckoutStorage | null): Stored {
  const stored = readJson(storageKey(paymentId), storage) as Stored | null;
  return { records: [], rfqSwaps: [], swaps: [], ...stored };
}

const store = (paymentId: string, storage: CheckoutStorage | null, value: Stored) =>
  writeJson(storageKey(paymentId), storage, value);

const upsert = <T>(list: T[], item: T, id: (entry: T) => string): T[] => [
  ...list.filter((entry) => id(entry) !== id(item)),
  item,
];

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function pageById<T extends { id: string }>(items: T[], page: PageRequest): PageResult<T> {
  assertPageRequest(page);
  const rows = items
    .filter((item) => page.after === undefined || item.id > page.after)
    .sort((a, b) => compare(a.id, b.id))
    .slice(0, page.limit + 1);
  return pageResult(rows, page.limit, (item) => item.id);
}

export class LocalSwapRepository implements AssetSwapRepository {
  readonly version = 6;
  // Rebuildable state: in memory only.
  private readonly scanned = new Set<string>();
  private readonly markets = new Map<string, MarketsEntry>();

  constructor(
    private readonly paymentId: string,
    private readonly storage: CheckoutStorage | null = defaultCheckoutStorage()
  ) {}

  private read(): Stored {
    return load(this.paymentId, this.storage);
  }

  /** Read, change and write back in one synchronous step; a failed write throws. */
  private update(change: (value: Stored) => void): void {
    const value = this.read();
    change(value);
    store(this.paymentId, this.storage, value);
  }

  async saveSwap(swap: AssetSwap) {
    this.update((v) => (v.swaps = upsert(v.swaps, swap, (s) => s.id)));
  }

  async getAssetSwapsPage(page: PageRequest) {
    return pageById(this.read().swaps, page);
  }

  async saveRfqSwap(record: RfqSwapRecord) {
    this.update((v) => (v.rfqSwaps = upsert(v.rfqSwaps, record, (r) => r.rfqId)));
  }

  async getRfqSwap(rfqId: string) {
    return this.read().rfqSwaps.find((r) => r.rfqId === rfqId);
  }

  async getRfqSwapsPage(filter: RfqFilter, page: PageRequest<RfqCursor>) {
    assertPageRequest(page);
    const { after } = page;
    const rows = this.read()
      .rfqSwaps.filter(
        (r) =>
          (filter.state === undefined || r.state === filter.state) &&
          (filter.since === undefined || r.updatedAt >= filter.since) &&
          (!after ||
            r.updatedAt > after.updatedAt ||
            (r.updatedAt === after.updatedAt && r.rfqId > after.rfqId))
      )
      .sort((a, b) => a.updatedAt - b.updatedAt || compare(a.rfqId, b.rfqId))
      .slice(0, page.limit + 1);
    return pageResult(rows, page.limit, (r) => ({ updatedAt: r.updatedAt, rfqId: r.rfqId }));
  }

  async removeRfqSwap(rfqId: string) {
    this.update((v) => (v.rfqSwaps = v.rfqSwaps.filter((r) => r.rfqId !== rfqId)));
  }

  async saveSwapRecord(record: SwapRecord) {
    this.update((v) => (v.records = upsert(v.records, record, (r) => r.id)));
  }

  async createSwapRecordIfAbsent(record: SwapRecord) {
    if (this.read().records.some((r) => r.id === record.id)) return false;
    await this.saveSwapRecord(record);
    return true;
  }

  async claimSwapFunding(id: string) {
    const record = this.read().records.find((r) => r.id === id);
    const claimable =
      record?.fundingSend === "unsent" &&
      record.fundingTxid === undefined &&
      record.fundingNotSubmitted === undefined;
    if (!claimable) return false;
    await this.saveSwapRecord({ ...record, fundingSend: "claimed" });
    return true;
  }

  async getSwapRecord(id: string) {
    return this.read().records.find((r) => r.id === id);
  }

  async getSwapRecordsPage(page: PageRequest) {
    return pageById(this.read().records, page);
  }

  async removeSwapRecord(id: string) {
    this.update((v) => (v.records = v.records.filter((r) => r.id !== id)));
  }

  async getScannedTxids() {
    return new Set(this.scanned);
  }

  async markTxidsScanned(txids: Iterable<string>) {
    for (const txid of txids) this.scanned.add(txid);
  }

  async getCachedMarkets(network: string, registry: string) {
    return this.markets.get(`${network} ${registry}`);
  }

  async saveCachedMarkets(network: string, registry: string, entry: MarketsEntry) {
    this.markets.set(`${network} ${registry}`, entry);
  }

  /** Removes the swaps and keeps `forward`: the money already sent stays on record. */
  async clear() {
    this.update((v) => Object.assign(v, { records: [], rfqSwaps: [], swaps: [] }));
    this.scanned.clear();
    this.markets.clear();
  }

  async [Symbol.asyncDispose]() {}
}

export function readForward(
  paymentId: string,
  storage: CheckoutStorage | null = defaultCheckoutStorage()
): Forward | null {
  try {
    return load(paymentId, storage).forward ?? null;
  } catch {
    return null;
  }
}

/** False when it could not be stored. */
export function writeForward(
  paymentId: string,
  forward: Forward,
  storage: CheckoutStorage | null = defaultCheckoutStorage()
): boolean {
  try {
    const value = load(paymentId, storage);
    store(paymentId, storage, { ...value, forward });
    return true;
  } catch {
    return false;
  }
}

/** The Lightning swaps this browser stored for the payment; none when they cannot be read. */
export function readSwapRecords(
  paymentId: string,
  storage: CheckoutStorage | null = defaultCheckoutStorage()
) {
  try {
    return load(paymentId, storage).records.filter((record) => record.family === "rfq");
  } catch {
    return [];
  }
}

/** Whether this browser started a Lightning swap for the payment. */
export function hasLightningRecords(
  paymentId: string,
  storage: CheckoutStorage | null = defaultCheckoutStorage()
): boolean {
  try {
    return load(paymentId, storage).records.length > 0;
  } catch {
    return false;
  }
}
