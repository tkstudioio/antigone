import type { Metadata } from "next";

import { AdminDisputesTable } from "@/components/admin-disputes-table";
import { H1 } from "@/components/ui/typography";

export const metadata: Metadata = { title: "Disputes" };

export default function AdminDisputesPage() {
  return (
    <>
      <H1 className="text-3xl">Disputes</H1>
      <AdminDisputesTable />
    </>
  );
}
