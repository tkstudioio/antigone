import type { Metadata } from "next";

import { AdminMerchantsTable } from "@/components/admin-merchants-table";
import { PageHeader } from "@/components/page-header";

export const metadata: Metadata = { title: "Merchants" };

export default function AdminMerchantsPage() {
  return (
    <>
      <PageHeader
        title="Merchants"
        description="Everyone who accepts payments through the gateway. Suspend a merchant to stop new payments."
      />
      <AdminMerchantsTable />
    </>
  );
}
