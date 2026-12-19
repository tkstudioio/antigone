"use client";

import { PageHeader } from "@/components/page-header";
import useProfileStore from "@/stores/profile";

/**
 * The dashboard's heading: the payments page, naming the signed-in account (navigation and
 * sign-out live in the merchant sidebar).
 */
export function DashboardWelcome({ actions }: { actions?: React.ReactNode }) {
  const username = useProfileStore((s) => s.account?.username);

  return (
    <PageHeader
      title="Payments"
      description={
        username
          ? `Signed in as ${username}. Every payment of your shop, from link to settlement.`
          : "Every payment of your shop, from link to settlement."
      }
      actions={actions}
    />
  );
}
