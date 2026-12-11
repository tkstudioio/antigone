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
  /** Builds the wallet for the unlocked key. Never throws; false when the operator is unreachable. */
  init: (privateKey: string, pubkey: string) => Promise<boolean>;
  clear: () => void;
};

export const useWalletStore = create<WalletStore>((set, get) => ({
  init: async (privateKey, pubkey) => {
    if (get().pubkey === pubkey && get().wallet) return true;
    try {
      const wallet = await Wallet.create({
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
      set({ wallet, pubkey, addresses });
      return true;
    } catch (error) {
      console.error("Wallet init failed (operator unreachable?)", error);
      return false;
    }
  },
  clear: () => set({ wallet: undefined, pubkey: undefined, addresses: undefined }),
}));
