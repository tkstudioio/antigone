import { create } from "zustand";

import { UnlockedAccount } from "@/types/account";

type ProfileStore = {
  /**
   * Unlocked identity. The private key lives in this tab's memory only, never in a browser
   * storage: a reload, a new tab and the idle lock all ask for the passphrase again.
   */
  account?: UnlockedAccount;
  setAccount: (account: UnlockedAccount) => void;
  clear: () => void;
};

/** Earlier versions cached the unlocked account, private key included, in `sessionStorage`. */
const LEGACY_SESSION_KEY = "unlocked-account";

if (typeof window !== "undefined") {
  try {
    window.sessionStorage.removeItem(LEGACY_SESSION_KEY);
  } catch {
    // Storage is blocked: nothing was cached there either.
  }
}

const useProfileStore = create<ProfileStore>((set) => ({
  setAccount: (account) => set({ account }),
  clear: () => set({ account: undefined }),
}));

export default useProfileStore;
