"use client";

import { Gavel, Settings, Store, Wallet } from "lucide-react";

import { AppShell, type AppShellSection } from "@/components/app-shell";
import { useOpenDisputeCount } from "@/hooks/admin";

/** The admin area's shell: sidebar, top bar and the page column around `children`. */
export function AdminShell({ children }: { children: React.ReactNode }) {
  const openDisputes = useOpenDisputeCount();
  // Add an entry here for each new admin page.
  const sections: AppShellSection[] = [
    {
      label: "Arbitration",
      links: [{ label: "Disputes", href: "/admin/disputes", icon: Gavel, badge: openDisputes }],
    },
    {
      label: "Gateway",
      links: [
        { label: "Merchants", href: "/admin/merchants", icon: Store },
        { label: "Settings", href: "/admin/settings", icon: Settings },
        { label: "Wallet", href: "/admin/wallet", icon: Wallet },
      ],
    },
  ];
  return (
    <AppShell areaLabel="Admin" home="/admin/disputes" sections={sections}>
      {children}
    </AppShell>
  );
}
