import type { Metadata } from "next";

import { AdminSettingsForm } from "@/components/admin-settings-form";
import { H1 } from "@/components/ui/typography";

export const metadata: Metadata = { title: "Gateway settings" };

export default function AdminSettingsPage() {
  return (
    <>
      <H1 className="text-3xl">Gateway settings</H1>
      <AdminSettingsForm />
    </>
  );
}
