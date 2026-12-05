"use client";

import Link from "next/link";
import { signOut, useSession } from "next-auth/react";
import { LogOut } from "lucide-react";

import { AccountPubkeyCard } from "@/components/account-pubkey-card";
import { Button } from "@/components/ui/button";
import { H1 } from "@/components/ui/typography";
import useProfileStore from "@/stores/profile";

export function DashboardWelcome() {
  const { data: session } = useSession();
  const clear = useProfileStore((s) => s.clear);

  async function logout() {
    clear();
    await signOut({ callbackUrl: "/login" });
  }

  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-6 px-6 py-12">
      <div className="flex items-center justify-between gap-4">
        <H1 className="text-3xl">Welcome{session ? `, ${session.user.username}` : ""}</H1>
        <Button variant="ghost" action="muted" size="sm" onClick={logout}>
          <LogOut />
          Sign out
        </Button>
      </div>
      <AccountPubkeyCard />
      <div className="flex gap-3">
        <Button variant="outline" asChild>
          <Link href="/settings">Settings</Link>
        </Button>
        <Button variant="outline" asChild>
          <Link href="/api-keys">API keys</Link>
        </Button>
      </div>
    </main>
  );
}
