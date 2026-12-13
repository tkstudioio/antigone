import type { Metadata } from "next";

import { MerchantSettingsForm } from "@/components/merchant-settings-form";
import { PaymentLinkSettingsCard } from "@/components/payment-link-settings-card";
import { H1 } from "@/components/ui/typography";

export const metadata: Metadata = { title: "Settings" };

export default function SettingsPage() {
  return (
    <>
      <H1 className="text-3xl">Settings</H1>
      <MerchantSettingsForm />
      <PaymentLinkSettingsCard />
    </>
  );
}
