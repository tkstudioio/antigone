import type { Metadata } from "next";

import { PaymentsHome } from "@/components/payments-home";

export const metadata: Metadata = { title: "Payments" };

// Landing page after login: the account setup until it is done, then the payments.
export default function DashboardPage() {
  return <PaymentsHome />;
}
