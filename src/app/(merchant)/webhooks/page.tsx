import type { Metadata } from "next";

import { H1 } from "@/components/ui/typography";
import { WebhookDeliveriesTable } from "@/components/webhook-deliveries-table";
import { WebhookSettingsCard } from "@/components/webhook-settings-card";

export const metadata: Metadata = { title: "Webhooks" };

export default function WebhooksPage() {
  return (
    <>
      <H1 className="text-3xl">Webhooks</H1>
      <WebhookSettingsCard />
      <WebhookDeliveriesTable />
    </>
  );
}
