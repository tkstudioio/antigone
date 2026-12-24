import type { Metadata } from "next";

import { MerchantSettingsForm } from "@/components/merchant-settings-form";
import { PageHeader } from "@/components/page-header";

export const metadata: Metadata = { title: "Settings" };

export default function SettingsPage() {
  return (
    <>
      <PageHeader
        title="Settings"
        description="Your business, where your money goes and the defaults of new payments."
      />
      <MerchantSettingsForm />
    </>
  );
}
