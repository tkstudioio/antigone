"use client";

import { KeyRound } from "lucide-react";
import { useIsClient } from "usehooks-ts";
import { Card, Muted, Separator, Skeleton, Typography } from "@tkstudio/design-system";
import { AccountListItem } from "@/components/accounts-list-item";
import { LoginActions } from "@/components/login-actions";
import { useAccountsList } from "@/hooks/accounts";

export default function LoginPage() {
  // useLocalStorage is not available during SSR: show a placeholder until we are on the client.
  const isClient = useIsClient();
  const accounts = useAccountsList();

  return (
    <div className="flex w-full flex-col gap-8">
      <div className="flex flex-col gap-2">
        <Typography as="h1" variant="h2" className="text-balance">
          Sign in
        </Typography>
        <Muted className="text-pretty">
          Choose an account saved on this device and unlock it with its passphrase.
        </Muted>
      </div>

      {!isClient ? (
        <Card className="gap-0 divide-y divide-border p-0" aria-busy aria-label="Loading accounts">
          {[0, 1].map((i) => (
            <div key={i} className="flex items-center gap-4 p-4">
              <Skeleton className="size-10 rounded-full" />
              <div className="flex flex-1 flex-col gap-2">
                <Skeleton className="h-4 w-1/3" />
                <Skeleton className="h-3 w-2/3" />
              </div>
            </div>
          ))}
        </Card>
      ) : accounts.length === 0 ? (
        <div className="flex flex-col items-center gap-4 rounded-lg border border-dashed border-border p-8 text-center">
          <span
            aria-hidden
            className="flex size-10 items-center justify-center rounded-md bg-muted text-muted-foreground [&_svg]:size-5"
          >
            <KeyRound />
          </span>
          <div className="flex flex-col gap-1">
            <p className="font-semibold text-heading">No accounts on this device</p>
            <Muted className="text-pretty">
              Create a new account or restore an existing one from your 12-word seed phrase.
            </Muted>
          </div>
        </div>
      ) : (
        <Card className="gap-0 divide-y divide-border p-0">
          {accounts.map((account) => (
            <AccountListItem key={account.pubkey} account={account} />
          ))}
        </Card>
      )}

      <div className="flex items-center gap-4">
        <Separator className="flex-1" />
        <Muted className="text-xs uppercase">or</Muted>
        <Separator className="flex-1" />
      </div>

      <LoginActions />
    </div>
  );
}
