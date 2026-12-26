"use client";

import { useEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { useIsClient } from "usehooks-ts";
import { signOut, useSession } from "next-auth/react";
import { PassphraseDialog } from "@/components/passphrase-dialog";
import { SmartphoneNfc, TriangleAlert } from "lucide-react";
import {
  Alert,
  AlertDescription,
  AlertDialog,
  AlertDialogAction,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  Muted,
} from "@tkstudio/design-system";
import { Identicon } from "@/components/identicon";
import { pubkeyOf, useAccountsList } from "@/hooks/accounts";
import useProfileStore from "@/stores/profile";
import { isGatedPath } from "@/lib/auth/gated-paths";
import { startIdleLock } from "@/lib/auth/idle-lock";
import { refreshNextAuthSession, settleSession } from "@/lib/auth/session-check";
import { decryptMnemonic } from "@/lib/auth/vault";
import { mnemonicToPrivateKey } from "@/lib/utils";

/**
 * Drops the in-memory key, on every page: after `IDLE_LOCK_MS` without activity, and when the
 * session has really ended, in this tab or another (then a page behind a session goes to /login).
 * A session that could not be read ends nothing: it is asked again until the server answers.
 */
export function KeyLock() {
  const { status } = useSession();
  const unlocked = useProfileStore((s) => Boolean(s.account));
  const clear = useProfileStore((s) => s.clear);
  const queryClient = useQueryClient();
  const router = useRouter();

  useEffect(() => {
    if (unlocked) return startIdleLock({ onLock: clear });
  }, [unlocked, clear]);

  useEffect(() => {
    if (status !== "unauthenticated") return;
    // Not `usePathname`: it would suspend this component on dynamic routes.
    const gated = () => isGatedPath(window.location.pathname);
    if (!unlocked && !gated()) return; // an anonymous visitor: nothing to settle
    return settleSession({
      onSignedIn: refreshNextAuthSession,
      onSignedOut: () => {
        clear();
        queryClient.clear();
        if (gated()) router.replace("/login");
      },
    });
  }, [status, unlocked, clear, queryClient, router]);

  return null;
}

/**
 * Unlocks the in-memory identity on the pages behind a session (public pages never need the key).
 * When the session is authenticated but the key is not in memory (reload, new tab, idle lock) it
 * asks for the passphrase (decrypts the stored mnemonic, derives the key with the passphrase as
 * 13th word). It reads the pathname, so it is mounted behind `Suspense`.
 * Every comparison uses the pubkey DERIVED from the private key, never a stored label. When the
 * unlocked key is not the session's identity it never proceeds silently: it asks to sign out or
 * to unlock the right account. Renders nothing when there is nothing to do.
 */
export function UnlockDialog() {
  const { data: session, status } = useSession();
  const account = useProfileStore((s) => s.account);
  const setAccount = useProfileStore((s) => s.setAccount);
  const clear = useProfileStore((s) => s.clear);
  const queryClient = useQueryClient();
  const accounts = useAccountsList();
  const isClient = useIsClient();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const sessionPubkey = status === "authenticated" ? session.user.pubkey : undefined;

  const gated = isGatedPath(usePathname());

  if (!sessionPubkey || !gated) return null;
  const lockedAccount = accounts.find((a) => a.pubkey === sessionPubkey);

  const handleSignOut = async (callbackUrl = "/login") => {
    clear();
    queryClient.clear();
    await signOut({ callbackUrl });
  };

  if (account) {
    if (pubkeyOf(account.privateKey) === sessionPubkey) return null;
    return (
      <AlertDialog open onOpenChange={() => {}}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Identity mismatch</AlertDialogTitle>
            <AlertDialogDescription>
              Nothing is verified or saved until this is resolved.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <Alert action="negative" icon={<TriangleAlert />}>
            <AlertDescription>
              The account unlocked in this browser is not the one you are signed in as.
            </AlertDescription>
          </Alert>
          <AlertDialogFooter>
            {lockedAccount && (
              <AlertDialogAction asChild>
                <Button variant="outline" action="muted" onClick={clear}>
                  Unlock {lockedAccount.username}
                </Button>
              </AlertDialogAction>
            )}
            <AlertDialogAction asChild>
              <Button action="negative" onClick={() => void handleSignOut("/login")}>
                Sign out
              </Button>
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    );
  }

  if (!isClient) return null; // local accounts are only readable in the browser

  // Signed in, but this device has no copy of the account: never a silent dead end.
  if (!lockedAccount) {
    return (
      <AlertDialog open onOpenChange={() => {}}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <span
              aria-hidden
              className="flex size-10 items-center justify-center rounded-md bg-warning/10 text-warning-text [&_svg]:size-5"
            >
              <SmartphoneNfc />
            </span>
            <AlertDialogTitle>
              {session?.user.username ?? "Your account"} is not on this device
            </AlertDialogTitle>
            <AlertDialogDescription>
              Restore it from your seed phrase to keep going, or sign out.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogAction asChild>
              <Button variant="ghost" action="muted" onClick={() => void handleSignOut("/login")}>
                Sign out
              </Button>
            </AlertDialogAction>
            <AlertDialogAction asChild>
              <Button onClick={() => void handleSignOut("/restore")}>
                Restore from seed phrase
              </Button>
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    );
  }

  const handleSubmit = async (passphrase: string) => {
    setPending(true);
    setError(null);
    try {
      const mnemonic = await decryptMnemonic(lockedAccount.vault, passphrase);
      const privateKey = mnemonicToPrivateKey(mnemonic, passphrase);
      const pubkey = pubkeyOf(privateKey);
      if (pubkey !== sessionPubkey) throw new Error("This passphrase unlocks a different account");
      setAccount({ username: lockedAccount.username, pubkey, privateKey });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Wrong passphrase");
    } finally {
      setPending(false);
    }
  };

  return (
    <PassphraseDialog
      open
      // Not dismissable: either unlock or sign out.
      dismissable={false}
      onOpenChange={() => {}}
      title={`Unlock ${lockedAccount.username}`}
      description="Enter your passphrase to continue."
      header={
        <div className="flex items-center gap-3 rounded-lg bg-muted p-3">
          <Identicon value={lockedAccount.pubkey} size={32} />
          <div className="flex min-w-0 flex-col">
            <span className="truncate font-semibold text-heading">{lockedAccount.username}</span>
            <Muted className="truncate font-mono text-xs">
              {lockedAccount.pubkey.slice(0, 10)}…{lockedAccount.pubkey.slice(-6)}
            </Muted>
          </div>
        </div>
      }
      submitLabel="Unlock"
      pending={pending}
      error={error}
      onSubmit={handleSubmit}
      secondaryLabel="Sign out"
      onSecondary={() => void handleSignOut("/login")}
    />
  );
}
