import { beforeEach, describe, expect, it, vi } from "vitest";

const create = vi.hoisted(() => vi.fn());
vi.mock("@arkade-os/sdk", () => ({
  IndexedDBContractRepository: class {},
  IndexedDBWalletRepository: class {},
  SingleKey: { fromHex: (key: string) => key },
  Wallet: { create },
  networks: {},
}));

import { DRAIN_TIMEOUT_MS, onWalletTeardown, trackWalletWork, useWalletStore } from "./wallet";

function fakeWallet(name: string) {
  return {
    name,
    dispose: vi.fn(async () => {}),
    getVtxoManager: vi.fn(async () => ({})),
    getContractManager: vi.fn(async () => ({})),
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
    await vi.waitFor(() => expect(a.dispose).toHaveBeenCalledOnce());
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
    await vi.waitFor(() => expect(a.dispose).toHaveBeenCalledOnce());
  });

  it("disposes the wallet when the key goes away", async () => {
    const a = fakeWallet("a");
    create.mockResolvedValueOnce(a);
    await store().init("key-a", "a");
    store().clear();
    expect(store().wallet).toBeUndefined();
    await vi.waitFor(() => expect(a.dispose).toHaveBeenCalledOnce());
  });

  it("stops the Lightning session, waits for work in flight, then disposes", async () => {
    const order: string[] = [];
    const a = fakeWallet("a");
    a.dispose.mockImplementation(async () => void order.push("dispose"));
    create.mockResolvedValueOnce(a);
    await store().init("key-a", "a");

    let endSession!: () => void;
    const off = onWalletTeardown(() => {
      order.push("session stopping");
      return new Promise<void>((resolve) => (endSession = resolve)).then(
        () => void order.push("session stopped")
      );
    });
    let endSend!: () => void;
    const send = trackWalletWork(
      new Promise<void>((resolve) => (endSend = resolve)).then(() => void order.push("sent"))
    );

    store().clear();
    off(); // the runtime's own cleanup runs right after
    expect(store().wallet).toBeUndefined();
    endSession();
    await new Promise((resolve) => setTimeout(resolve));
    expect(order).toEqual(["session stopping", "session stopped"]);
    endSend();
    await send;
    await vi.waitFor(() => expect(a.dispose).toHaveBeenCalledOnce());
    expect(order).toEqual(["session stopping", "session stopped", "sent", "dispose"]);
  });

  it("disposes anyway when the work never ends, and cannot be revived by it", async () => {
    vi.useFakeTimers();
    try {
      const a = fakeWallet("a");
      create.mockResolvedValueOnce(a);
      await store().init("key-a", "a");
      const off = onWalletTeardown(() => new Promise(() => {}));
      store().clear();
      off();
      await vi.advanceTimersByTimeAsync(DRAIN_TIMEOUT_MS - 1);
      expect(a.dispose).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(a.dispose).toHaveBeenCalledOnce();
      await expect(a.getVtxoManager()).rejects.toThrow("locked");
      await expect(a.getContractManager()).rejects.toThrow("locked");
    } finally {
      vi.useRealTimers();
    }
  });

  it("drops the old wallet as soon as another account's one is asked for", async () => {
    const a = fakeWallet("a");
    create.mockResolvedValueOnce(a);
    await store().init("key-a", "a");
    pendingCreate();
    void store().init("key-b", "b");
    expect(store().wallet).toBeUndefined();
    await vi.waitFor(() => expect(a.dispose).toHaveBeenCalledOnce());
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
