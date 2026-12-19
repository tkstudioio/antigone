import type { Metadata } from "next";

import { DashboardWelcome } from "@/components/dashboard-welcome";
import { PaymentsTable } from "@/components/payments-table";

export const metadata: Metadata = { title: "Payments" };

// Landing page after login: the work surface (first-run card or summary + New payment), then the
// payments. The account key stays in the user menu.
export default function DashboardPage() {
  return (
    <>
      <DashboardWelcome />
      <PaymentsTable />
    </>
  );
}
