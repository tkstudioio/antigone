import type { Metadata } from "next";

import { CreatePaymentDialog } from "@/components/create-payment-dialog";
import { DashboardWelcome } from "@/components/dashboard-welcome";
import { PaymentsTable } from "@/components/payments-table";

export const metadata: Metadata = { title: "Payments" };

// Landing page after login: who is signed in (the key unlocked in this browser) and the payments.
export default function DashboardPage() {
  return (
    <>
      <DashboardWelcome />
      <div className="flex justify-end">
        <CreatePaymentDialog />
      </div>
      <PaymentsTable />
    </>
  );
}
