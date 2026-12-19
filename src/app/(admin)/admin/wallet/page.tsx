import { Suspense } from "react";
import type { Metadata } from "next";

import { WalletOverview } from "@/components/wallet-overview";

export const metadata: Metadata = { title: "Wallet" };

// `WalletOverview` reads `?tx=` from the URL, so it renders inside a Suspense boundary.
// The page heading (and the Receive / Send actions) live in `WalletOverview`.
export default function AdminWalletPage() {
  return (
    <Suspense fallback={null}>
      <WalletOverview area="admin" />
    </Suspense>
  );
}
