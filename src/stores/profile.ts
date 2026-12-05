import { create } from "zustand";

import { UnlockedAccount } from "@/types/account";

import { clearUnlockedAccount, writeUnlockedAccount } from "@/lib/auth/session-vault";

type ProfileStore = {
  /** Unlocked identity; the private key lives in memory (and the tab's sessionStorage) only. */
  account?: UnlockedAccount;
  setAccount: (account: UnlockedAccount) => void;
  clear: () => void;
};

const useProfileStore = create<ProfileStore>((set) => ({
  setAccount: (account) => {
    // Cache for the lifetime of the tab: a reload rehydrates without asking for the passphrase.
    writeUnlockedAccount(account);
    set({ account });
  },
  clear: () => {
    clearUnlockedAccount();
    set({ account: undefined });
  },
}));

export default useProfileStore;
