import type { Metadata } from "next";

import { AdminMerchantsTable } from "@/components/admin-merchants-table";
import { H1 } from "@/components/ui/typography";

export const metadata: Metadata = { title: "Merchants" };

export default function AdminMerchantsPage() {
  return (
    <>
      <H1 className="text-3xl">Merchants</H1>
      <AdminMerchantsTable />
    </>
  );
}
