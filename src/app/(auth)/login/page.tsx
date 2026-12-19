"use client";

import { useIsClient } from "usehooks-ts";
import { Card, Muted, Skeleton, Typography } from "@tkstudio/design-system";
import { AccountListItem, AccountSignIn } from "@/components/accounts-list-item";
import { LoginActions, LoginLinks } from "@/components/login-actions";
import { useAccountsList } from "@/hooks/accounts";

export default function LoginPage() {
  // useLocalStorage is not available during SSR: show a placeholder until we are on the client.
  const isClient = useIsClient();
  const accounts = useAccountsList();
  const [only] = accounts;

  const title = !isClient
    ? "Sign in"
    : accounts.length === 0
      ? "Get started"
      : accounts.length === 1
        ? "Welcome back"
        : "Choose an account";

  return (
    <div className="flex w-full flex-col gap-8">
      <div className="flex flex-col gap-2">
        <Typography as="h1" variant="h2" className="text-balance">
          {title}
        </Typography>
        {isClient && accounts.length === 0 && (
          <Muted className="text-pretty">Create an account, or restore one you already have.</Muted>
        )}
      </div>

      {!isClient ? (
        <Card className="gap-0 divide-y divide-border p-0" aria-busy aria-label="Loading accounts">
          <div className="flex items-center gap-4 p-4">
            <Skeleton className="size-10 rounded-full" />
            <div className="flex flex-1 flex-col gap-2">
              <Skeleton className="h-4 w-1/3" />
              <Skeleton className="h-3 w-2/3" />
            </div>
          </div>
        </Card>
      ) : accounts.length === 0 ? (
        <LoginActions />
      ) : accounts.length === 1 ? (
        <>
          <AccountSignIn key={only.pubkey} account={only} />
          <LoginLinks />
        </>
      ) : (
        <>
          <Card className="gap-0 divide-y divide-border p-0">
            {accounts.map((account) => (
              <AccountListItem key={account.pubkey} account={account} />
            ))}
          </Card>
          <LoginLinks />
        </>
      )}
    </div>
  );
}
