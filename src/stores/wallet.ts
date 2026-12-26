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
  /** Drops the wallet and stops its background work, which holds the key. */
  clear: () => void;
};

/** Stops the wallet's background renewals and subscriptions. */
function dispose(wallet: Wallet | undefined) {
  void wallet?.dispose().catch(() => {});
}

export const useWalletStore = create<WalletStore>((set, get) => {
  /** The latest `init` still running; a run that is no longer this one must install nothing. */
  let current: { pubkey: string; done: Promise<boolean> } | null = null;

  const clear = () => {
    current = null;
    const { wallet } = get();
    set({ wallet: undefined, pubkey: undefined, addresses: undefined });
    dispose(wallet);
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
        dispose(wallet);
        return false;
      }
      set({ wallet, pubkey, addresses });
      return true;
    } catch (error) {
      dispose(wallet);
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
