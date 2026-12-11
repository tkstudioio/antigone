import type { Metadata } from "next";

import { DashboardWelcome } from "@/components/dashboard-welcome";
import { PaymentsTable } from "@/components/payments-table";

export const metadata: Metadata = { title: "Payments" };

// Landing page after login: who is signed in (the key unlocked in this browser) and the payments.
export default function DashboardPage() {
  return (
    <>
      <DashboardWelcome />
      <PaymentsTable />
    </>
  );
}
