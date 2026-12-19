import type { Metadata } from "next";

import { AdminDisputesTable } from "@/components/admin-disputes-table";
import { PageHeader } from "@/components/page-header";

export const metadata: Metadata = { title: "Disputes" };

export default function AdminDisputesPage() {
  return (
    <>
      <PageHeader
        title="Disputes"
        description="Payments a buyer disputed, ordered by your arbitration deadline."
      />
      <AdminDisputesTable />
    </>
  );
}
