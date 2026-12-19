"use client";

import { BookOpen, KeyRound, ReceiptText, Settings, Wallet, Webhook } from "lucide-react";

import { AppShell, type AppShellSection } from "@/components/app-shell";

const sections: AppShellSection[] = [
  {
    links: [
      { label: "Payments", href: "/dashboard", icon: ReceiptText, match: ["/payments"] },
      { label: "Wallet", href: "/wallet", icon: Wallet },
    ],
  },
  {
    label: "Developers",
    links: [
      { label: "Webhooks", href: "/webhooks", icon: Webhook },
      { label: "API keys", href: "/api-keys", icon: KeyRound },
      { label: "Docs", href: "/docs", icon: BookOpen, newTab: true },
    ],
  },
  { links: [{ label: "Settings", href: "/settings", icon: Settings }] },
];

/** The merchant area's shell: sidebar, top bar and the page column around `children`. */
export function MerchantShell({ children }: { children: React.ReactNode }) {
  return (
    <AppShell areaLabel="Merchant" home="/dashboard" sections={sections}>
      {children}
    </AppShell>
  );
}
