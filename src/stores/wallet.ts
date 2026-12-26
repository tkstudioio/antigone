import { create } from "zustand";
import {
  IndexedDBContractRepository,
  IndexedDBWalletRepository,
  SingleKey,
  Wallet,
} from "@arkade-os/sdk";

import { OPERATOR_URL } from "@/lib/ark/operator";

type WalletStore = {
  /** The wallet of the unlocked key, for `pubkey`; absent while locked or the operator is down. */
  wallet?: Wallet;
  pubkey?: string;
  addresses?: { offchainAddress: string; boardingAddress: string };
  /**
   * Builds the wallet for the unlocked key. Never throws; false when it was not installed: the
   * operator is unreachable, or the key was locked or switched meanwhile.
   */
  init: (privateKey: string, pubkey: string) => Promise<boolean>;
  /** Drops the wallet at once, then stops its background work, which holds the key. */
  clear: () => void;
};

/** How long a dropped wallet may finish what it started: an exit waits for a batch, up to ~1 min. */
export const DRAIN_TIMEOUT_MS = 90_000;

const teardowns = new Set<() => Promise<unknown>>();
const inFlight = new Set<Promise<unknown>>();

/** Runs `stop` before the wallet is disposed (what works on top of it). Returns the undo. */
export function onWalletTeardown(stop: () => Promise<unknown>): () => void {
  teardowns.add(stop);
  return () => void teardowns.delete(stop);
}

/** Marks `work` as moving money: a wallet dropped meanwhile lets it finish before it is disposed. */
export function trackWalletWork<T>(work: Promise<T>): Promise<T> {
  const settled = work.then(
    () => {},
    () => {}
  );
  inFlight.add(settled);
  void settled.then(() => inFlight.delete(settled));
  return work;
}

/**
 * Stops the wallet's background renewals and subscriptions, for good: the SDK builds its managers
 * again on demand, even after `dispose`, and those hold the key.
 */
async function dispose(wallet: Wallet | undefined) {
  if (!wallet) return;
  const locked = () => Promise.reject(new Error("The wallet is locked"));
  wallet.getVtxoManager = locked;
  wallet.getContractManager = locked;
  await wallet.dispose().catch(() => {});
}

/** Lightning first, then the work in flight (both within the timeout), then the wallet. */
async function tearDown(wallet: Wallet | undefined) {
  if (!wallet) return;
  const stopping = [...teardowns].map((stop) => stop());
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    Promise.allSettled(stopping).then(() => Promise.allSettled([...inFlight])),
    new Promise((resolve) => (timer = setTimeout(resolve, DRAIN_TIMEOUT_MS))),
  ]);
  clearTimeout(timer);
  await dispose(wallet);
}

export const useWalletStore = create<WalletStore>((set, get) => {
  /** The latest `init` still running; a run that is no longer this one must install nothing. */
  let current: { pubkey: string; done: Promise<boolean> } | null = null;

  const clear = () => {
    current = null;
    const { wallet } = get();
    set({ wallet: undefined, pubkey: undefined, addresses: undefined });
    void tearDown(wallet);
  };

  async function build(
    privateKey: string,
    pubkey: string,
    isCurrent: () => boolean
  ): Promise<boolean> {
    let wallet: Wallet | undefined;
    try {
      wallet = await Wallet.create({
        identity: SingleKey.fromHex(privateKey),
        service: { operatorUrl: OPERATOR_URL },
        // One IndexedDB per identity: the SDK's default name would leak one account's coins into
        // another's on the same browser.
        storage: {
          walletRepository: new IndexedDBWalletRepository(`antigone-pay-wallet-${pubkey}`),
          contractRepository: new IndexedDBContractRepository(`antigone-pay-contracts-${pubkey}`),
        },
      });
      const addresses = {
        offchainAddress: await wallet.getAddress(),
        boardingAddress: await wallet.getBoardingAddress(),
      };
      if (!isCurrent()) {
        void dispose(wallet);
        return false;
      }
      set({ wallet, pubkey, addresses });
      return true;
    } catch (error) {
      void dispose(wallet);
      console.error("Wallet init failed (operator unreachable?)", error);
      return false;
    }
  }

  return {
    init: (privateKey, pubkey) => {
      if (get().pubkey === pubkey && get().wallet) return Promise.resolve(true);
      if (current?.pubkey === pubkey) return current.done;
      clear();
      const run: { pubkey: string; done: Promise<boolean> } = {
        pubkey,
        done: Promise.resolve(false),
      };
      current = run;
      run.done = build(privateKey, pubkey, () => current === run).finally(() => {
        if (current === run) current = null;
      });
      return run.done;
    },
    clear,
  };
});
