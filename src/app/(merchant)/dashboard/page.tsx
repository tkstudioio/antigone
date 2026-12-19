import type { Metadata } from "next";

import { AccountPubkeyCard } from "@/components/account-pubkey-card";
import { CreatePaymentDialog } from "@/components/create-payment-dialog";
import { DashboardWelcome } from "@/components/dashboard-welcome";
import { PaymentsTable } from "@/components/payments-table";

export const metadata: Metadata = { title: "Payments" };

// Landing page after login: the payments, with who is signed in (the key unlocked in this browser).
export default function DashboardPage() {
  return (
    <>
      <DashboardWelcome actions={<CreatePaymentDialog />} />
      <AccountPubkeyCard />
      <PaymentsTable />
    </>
  );
}
