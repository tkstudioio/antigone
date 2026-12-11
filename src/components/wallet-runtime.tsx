"use client";

import { useWalletAutoInit, useWalletNotifications } from "@/hooks/wallet";

/** Builds the wallet of the unlocked key and keeps its queries fresh. Renders nothing. */
export function WalletRuntime() {
  useWalletAutoInit();
  useWalletNotifications();
  return null;
}
