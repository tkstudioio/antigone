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
import { PassphraseDialog, PassphraseField } from "@/components/passphrase-dialog";
import { useLoginMutation, useRemoveAccount } from "@/hooks/accounts";
import { StoredAccount } from "@/types/account";

function shortKey(pubkey: string) {
  return `${pubkey.slice(0, 10)}…${pubkey.slice(-6)}`;
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : null;
}

/** Forgets an account on this device (the account itself is untouched). */
export function RemoveAccountButton({ account }: { account: StoredAccount }) {
  const removeAccount = useRemoveAccount();

  return (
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
            The account is not deleted. You can restore it with your seed phrase and passphrase.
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
              Remove
            </Button>
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** One of several accounts: a row that opens the passphrase dialog. */
export function AccountListItem({ account }: { account: StoredAccount }) {
  const loginMutation = useLoginMutation();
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
              {shortKey(account.pubkey)}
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
        <RemoveAccountButton account={account} />
      </div>

      <PassphraseDialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) loginMutation.reset();
        }}
        title={`Sign in as ${account.username}`}
        submitLabel="Sign in"
        pending={isPending}
        error={errorMessage(loginMutation.error)}
        onSubmit={(passphrase) => loginMutation.mutate({ account, passphrase })}
      />
    </>
  );
}

/** The only account on this device: its passphrase prompt sits right on the page. */
export function AccountSignIn({ account }: { account: StoredAccount }) {
  const loginMutation = useLoginMutation();
  const [passphrase, setPassphrase] = useState("");

  return (
    <form
      className="flex flex-col gap-6"
      onSubmit={(e) => {
        e.preventDefault();
        if (passphrase && !loginMutation.isPending) loginMutation.mutate({ account, passphrase });
      }}
    >
      <div className="flex items-center gap-4 rounded-lg bg-muted p-4">
        <Identicon value={account.pubkey} />
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="truncate font-semibold text-heading">{account.username}</span>
          <span className="truncate font-mono text-xs text-muted-foreground">
            {shortKey(account.pubkey)}
          </span>
        </div>
        <RemoveAccountButton account={account} />
      </div>

      <PassphraseField
        value={passphrase}
        onChange={(value) => {
          setPassphrase(value);
          if (loginMutation.isError) loginMutation.reset();
        }}
        error={errorMessage(loginMutation.error)}
        autoFocus
      />

      <Button
        type="submit"
        size="lg"
        className="w-full"
        loading={loginMutation.isPending}
        disabled={passphrase.length === 0}
      >
        Sign in
      </Button>
    </form>
  );
}
