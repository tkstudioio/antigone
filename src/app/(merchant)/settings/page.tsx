import type { Metadata } from "next";

import { MerchantSettingsForm } from "@/components/merchant-settings-form";
import { PageHeader } from "@/components/page-header";
import { PaymentLinkSettingsCard } from "@/components/payment-link-settings-card";

export const metadata: Metadata = { title: "Settings" };

export default function SettingsPage() {
  return (
    <>
      <PageHeader
        title="Settings"
        description="Where your payments land and how new payment links behave. Every change is signed with your key."
      />
      <div className="flex max-w-2xl flex-col gap-6">
        <MerchantSettingsForm />
        <PaymentLinkSettingsCard />
      </div>
    </>
  );
}
