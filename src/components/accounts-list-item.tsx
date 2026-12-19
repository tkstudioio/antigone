"use client";

import { useState } from "react";
import { ChevronRight, Trash2 } from "lucide-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
  Button,
  Spinner,
} from "@tkstudio/design-system";
import { Identicon } from "@/components/identicon";
import { PassphraseDialog } from "@/components/passphrase-dialog";
import { useLoginMutation, useRemoveAccount } from "@/hooks/accounts";
import { StoredAccount } from "@/types/account";

export function AccountListItem({ account }: { account: StoredAccount }) {
  const loginMutation = useLoginMutation();
  const removeAccount = useRemoveAccount();
  const [open, setOpen] = useState(false);
  const isPending = loginMutation.isPending;

  return (
    <>
      <div className="group/account flex items-center gap-1 pr-2 transition-colors hover:bg-card-hover">
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-label={`Sign in as ${account.username}`}
          className="flex min-w-0 flex-1 items-center gap-4 p-4 text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset"
        >
          <Identicon value={account.pubkey} />
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="truncate font-semibold text-heading">{account.username}</span>
            <span className="truncate font-mono text-xs text-muted-foreground">
              {account.pubkey.slice(0, 10)}…{account.pubkey.slice(-6)}
            </span>
          </div>
          {isPending ? (
            <Spinner className="size-4 shrink-0 text-muted-foreground" />
          ) : (
            <ChevronRight
              className="size-4 shrink-0 text-muted-foreground transition-transform motion-safe:group-hover/account:translate-x-0.5"
              aria-hidden
            />
          )}
        </button>

        <AlertDialog>
          <AlertDialogTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              action="muted"
              size="icon-sm"
              aria-label={`Remove ${account.username} from this device`}
              disabled={removeAccount.isPending}
            >
              <Trash2 />
            </Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Remove {account.username} from this device?</AlertDialogTitle>
              <AlertDialogDescription>
                This only forgets the account on this device: the account itself is not deleted. You
                will need your 12-word seed phrase and passphrase to restore it.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel asChild>
                <Button variant="ghost" action="muted">
                  Cancel
                </Button>
              </AlertDialogCancel>
              <AlertDialogAction asChild>
                <Button action="negative" onClick={() => removeAccount.mutate(account.pubkey)}>
                  Remove from this device
                </Button>
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>

      <PassphraseDialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) loginMutation.reset();
        }}
        title={`Sign in as ${account.username}`}
        description="Enter the passphrase to unlock the account."
        submitLabel="Sign in"
        pending={isPending}
        error={loginMutation.error instanceof Error ? loginMutation.error.message : null}
        onSubmit={(passphrase) => loginMutation.mutate({ account, passphrase })}
      />
    </>
  );
}
