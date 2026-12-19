import type { Metadata } from "next";

import { PageHeader } from "@/components/page-header";
import { WebhookDeliveriesTable } from "@/components/webhook-deliveries-table";
import { WebhookSettingsCard } from "@/components/webhook-settings-card";

export const metadata: Metadata = { title: "Webhooks" };

export default function WebhooksPage() {
  return (
    <>
      <PageHeader
        title="Webhooks"
        description="Get a call on your server whenever a payment changes."
      />
      <div className="flex max-w-2xl flex-col gap-6">
        <WebhookSettingsCard />
      </div>
      <WebhookDeliveriesTable />
    </>
  );
}
