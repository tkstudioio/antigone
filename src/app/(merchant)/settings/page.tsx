import type { Metadata } from "next";

import { MerchantSettingsForm } from "@/components/merchant-settings-form";
import { PageHeader } from "@/components/page-header";

export const metadata: Metadata = { title: "Settings" };

export default function SettingsPage() {
  return (
    <>
      <PageHeader title="Settings" description="Your business and how you get paid." />
      <div className="flex max-w-2xl flex-col gap-6">
        <MerchantSettingsForm />
      </div>
    </>
  );
}
