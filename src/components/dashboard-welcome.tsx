"use client";

import { AccountPubkeyCard } from "@/components/account-pubkey-card";
import { H1 } from "@/components/ui/typography";
import useProfileStore from "@/stores/profile";

// Placeholder landing content; navigation and sign-out live in the merchant sidebar. Shows the
// identity unlocked in this browser, not what the server reports.
export function DashboardWelcome() {
  const username = useProfileStore((s) => s.account?.username);

  return (
    <>
      <H1 className="text-3xl">Welcome{username ? `, ${username}` : ""}</H1>
      <AccountPubkeyCard />
    </>
  );
}
