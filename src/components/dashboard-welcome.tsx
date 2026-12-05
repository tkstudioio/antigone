"use client";

import { useSession } from "next-auth/react";

import { AccountPubkeyCard } from "@/components/account-pubkey-card";
import { H1 } from "@/components/ui/typography";

// Placeholder landing content; navigation and sign-out live in the merchant sidebar.
export function DashboardWelcome() {
  const { data: session } = useSession();

  return (
    <>
      <H1 className="text-3xl">Welcome{session ? `, ${session.user.username}` : ""}</H1>
      <AccountPubkeyCard />
    </>
  );
}
