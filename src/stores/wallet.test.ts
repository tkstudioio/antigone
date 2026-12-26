import { beforeEach, describe, expect, it, vi } from "vitest";

const create = vi.hoisted(() => vi.fn());
vi.mock("@arkade-os/sdk", () => ({
  IndexedDBContractRepository: class {},
  IndexedDBWalletRepository: class {},
  SingleKey: { fromHex: (key: string) => key },
  Wallet: { create },
  networks: {},
}));

import { useWalletStore } from "./wallet";

function fakeWallet(name: string) {
  return {
    name,
    dispose: vi.fn(async () => {}),
    getAddress: async () => `${name}-ark`,
    getBoardingAddress: async () => `${name}-onchain`,
  };
}

/** `Wallet.create` answers when the test says so. */
function pendingCreate() {
  let resolve!: (wallet: ReturnType<typeof fakeWallet>) => void;
  let reject!: (error: Error) => void;
  create.mockImplementationOnce(
    () =>
      new Promise((res, rej) => {
        resolve = res;
        reject = rej;
      })
  );
  return {
    resolve: (wallet: ReturnType<typeof fakeWallet>) => resolve(wallet),
    reject: (error: Error) => reject(error),
  };
}

const store = () => useWalletStore.getState();

describe("wallet store", () => {
  beforeEach(() => {
    store().clear();
    create.mockReset();
  });

  it("does not install the previous account's wallet after a switch", async () => {
    const slowA = pendingCreate();
    const initA = store().init("key-a", "a");
    const b = fakeWallet("b");
    create.mockResolvedValueOnce(b);
    await store().init("key-b", "b");

    const a = fakeWallet("a");
    slowA.resolve(a);
    await initA;

    expect(store().pubkey).toBe("b");
    expect(store().wallet).toBe(b);
    expect(store().addresses?.offchainAddress).toBe("b-ark");
    expect(a.dispose).toHaveBeenCalledOnce();
    expect(b.dispose).not.toHaveBeenCalled();
  });

  it("does not install a wallet that finishes after the key was locked", async () => {
    const slow = pendingCreate();
    const init = store().init("key-a", "a");
    store().clear();
    const a = fakeWallet("a");
    slow.resolve(a);
    await init;
    expect(store().wallet).toBeUndefined();
    expect(a.dispose).toHaveBeenCalledOnce();
  });

  it("disposes the wallet when the key goes away", async () => {
    const a = fakeWallet("a");
    create.mockResolvedValueOnce(a);
    await store().init("key-a", "a");
    store().clear();
    expect(store().wallet).toBeUndefined();
    expect(a.dispose).toHaveBeenCalledOnce();
  });

  it("drops the old wallet as soon as another account's one is asked for", async () => {
    const a = fakeWallet("a");
    create.mockResolvedValueOnce(a);
    await store().init("key-a", "a");
    pendingCreate();
    void store().init("key-b", "b");
    expect(store().wallet).toBeUndefined();
    expect(a.dispose).toHaveBeenCalledOnce();
  });

  it("builds one wallet for two calls with the same key", async () => {
    const a = fakeWallet("a");
    create.mockResolvedValue(a);
    expect(await Promise.all([store().init("k", "a"), store().init("k", "a")])).toEqual([
      true,
      true,
    ]);
    expect(await store().init("k", "a")).toBe(true);
    expect(create).toHaveBeenCalledOnce();
  });

  it("answers false when the operator is unreachable, and can be tried again", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    create.mockRejectedValueOnce(new Error("down"));
    expect(await store().init("k", "a")).toBe(false);
    create.mockResolvedValueOnce(fakeWallet("a"));
    expect(await store().init("k", "a")).toBe(true);
    log.mockRestore();
  });
});
