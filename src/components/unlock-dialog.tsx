"use client";

import { useEffect, useState } from "react";
import { signOut, useSession } from "next-auth/react";
import { PassphraseDialog } from "@/components/passphrase-dialog";
import { useAccountsList } from "@/hooks/accounts";
import useProfileStore from "@/stores/profile";
import { clearUnlockedAccount, readUnlockedAccount } from "@/lib/auth/session-vault";
import { decryptMnemonic } from "@/lib/auth/vault";
import { mnemonicToPrivateKey } from "@/lib/utils";

/**
 * Restores the in-memory identity after a reload. When the session is authenticated but the key is
 * not in memory: rehydrate it from the tab cache if it matches the session, otherwise ask for the
 * passphrase (decrypts the stored mnemonic, derives the key with the passphrase as 13th word).
 * Renders nothing when there is nothing to unlock.
 */
export function UnlockDialog() {
  const { data: session, status } = useSession();
  const account = useProfileStore((s) => s.account);
  const setAccount = useProfileStore((s) => s.setAccount);
  const accounts = useAccountsList();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const sessionPubkey = status === "authenticated" ? session.user.pubkey : undefined;

  useEffect(() => {
    // Logged out or session expired: drop any cached key.
    if (status === "unauthenticated") return clearUnlockedAccount();
    if (!sessionPubkey || account) return;
    const cached = readUnlockedAccount();
    if (!cached) return;
    if (cached.pubkey === sessionPubkey) setAccount(cached);
    else clearUnlockedAccount();
  }, [status, sessionPubkey, account, setAccount]);

  if (!sessionPubkey || account) return null;
  // Matching cache: the effect above is rehydrating it, no dialog (no flash).
  if (readUnlockedAccount()?.pubkey === sessionPubkey) return null;

  const lockedAccount = accounts.find((a) => a.pubkey === sessionPubkey);
  if (!lockedAccount) return null;

  const handleSubmit = async (passphrase: string) => {
    setPending(true);
    setError(null);
    try {
      const mnemonic = await decryptMnemonic(lockedAccount.vault, passphrase);
      const privateKey = mnemonicToPrivateKey(mnemonic, passphrase);
      setAccount({ username: lockedAccount.username, pubkey: lockedAccount.pubkey, privateKey });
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
      description="Enter the passphrase to unlock your key on this device."
      submitLabel="Unlock"
      pending={pending}
      error={error}
      onSubmit={handleSubmit}
      secondaryLabel="Sign out"
      onSecondary={() => void signOut({ callbackUrl: "/login" })}
    />
  );
}
