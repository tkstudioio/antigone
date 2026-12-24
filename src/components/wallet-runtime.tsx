"use client";

import { useWalletAutoInit, useWalletNotifications } from "@/hooks/wallet";
import { useLightningRuntime } from "@/hooks/wallet-lightning";

/**
 * Builds the wallet of the unlocked key, keeps its queries fresh and runs its Lightning swaps.
 * Renders nothing.
 */
export function WalletRuntime() {
  useWalletAutoInit();
  useWalletNotifications();
  useLightningRuntime();
  return null;
}
