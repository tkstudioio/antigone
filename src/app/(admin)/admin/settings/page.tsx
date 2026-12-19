import type { Metadata } from "next";

import { AdminSettingsForm } from "@/components/admin-settings-form";
import { PageHeader } from "@/components/page-header";

export const metadata: Metadata = { title: "Gateway settings" };

export default function AdminSettingsPage() {
  return (
    <>
      <PageHeader
        title="Gateway settings"
        description="The fee every payment contract pays you, and the address it is paid to."
      />
      <AdminSettingsForm />
    </>
  );
}
