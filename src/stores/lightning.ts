import { create } from "zustand";

import type { SwapClient } from "@/lib/lightning/client";
import type { LightningSession } from "@/lib/lightning/session";

type LightningStore = {
  /** The swap session of the unlocked account; absent while locked or with Lightning off. */
  session?: LightningSession<SwapClient>;
  pubkey?: string;
  /** The client this tab runs, when it is the one that does. */
  client?: SwapClient;
  /** Why the stored swaps could not be reopened (retried by itself). */
  error?: string;
};

export const useLightningStore = create<LightningStore>(() => ({}));
