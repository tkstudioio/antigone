"use client";

import { KeyRound, LayoutDashboard, Settings, Wallet, Webhook } from "lucide-react";

import { AppShell, type AppShellSection } from "@/components/app-shell";

const sections: AppShellSection[] = [
  {
    label: "Payments",
    links: [
      { label: "Dashboard", href: "/dashboard", icon: LayoutDashboard, match: ["/payments"] },
      { label: "Wallet", href: "/wallet", icon: Wallet },
    ],
  },
  {
    label: "Developers",
    links: [
      { label: "Webhooks", href: "/webhooks", icon: Webhook },
      { label: "API keys", href: "/api-keys", icon: KeyRound },
    ],
  },
  { label: "Account", links: [{ label: "Settings", href: "/settings", icon: Settings }] },
];

/** The merchant area's shell: sidebar, top bar and the page column around `children`. */
export function MerchantShell({ children }: { children: React.ReactNode }) {
  return (
    <AppShell areaLabel="Merchant" home="/dashboard" sections={sections}>
      {children}
    </AppShell>
  );
}
