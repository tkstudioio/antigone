import type { Metadata } from "next";

import { WalletOverview } from "@/components/wallet-overview";
import { H1 } from "@/components/ui/typography";

export const metadata: Metadata = { title: "Wallet" };

export default function AdminWalletPage() {
  return (
    <>
      <H1 className="text-3xl">Wallet</H1>
      <WalletOverview />
    </>
  );
}
