import type { Metadata } from "next";

import { WalletOverview } from "@/components/wallet-overview";

export const metadata: Metadata = { title: "Wallet" };

// The page heading (and the Receive / Send actions) live in `WalletOverview`.
export default function AdminWalletPage() {
  return <WalletOverview />;
}
