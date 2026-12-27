"use client";

import { signMessage } from "@/lib/auth/signature";
import { currentAudience } from "@/lib/auth/audience";
import { loginChallengeMessage } from "@/lib/auth/signed-envelope";
import { postSigned } from "@/lib/auth/signed-request";
import { decryptMnemonic, encryptMnemonic } from "@/lib/auth/vault";
import { normalizeMnemonic, seedPhraseProblem } from "@/lib/auth/seed-phrase";
import { backend } from "@/lib/backend";
import { derivePubkey, mnemonicToPrivateKey } from "@/lib/utils";
import useProfileStore from "@/stores/profile";
import { StoredAccount } from "@/types/account";
import { newPassphraseSchema, usernameSchema } from "@/validators";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation } from "@tanstack/react-query";
import { getSession, signIn } from "next-auth/react";
import { useRouter } from "next/navigation";
import { useMemo } from "react";
import { useForm } from "react-hook-form";
import { useLocalStorage } from "usehooks-ts";
import * as z from "zod";

const ACCOUNTS_STORAGE_KEY = "accounts";

/**
 * Reactive list of local accounts. Backed by `useLocalStorage`: every write
 * (create/restore/remove, which use the same key) automatically updates the
 * list without needing to invalidate queries.
 */
export function useAccountsList(): StoredAccount[] {
  const [accounts] = useLocalStorage<StoredAccount[]>(ACCOUNTS_STORAGE_KEY, []);
  // Discard entries without an encrypted vault (unreadable).
  return accounts.filter((account) => Boolean(account?.vault));
}

export type MerchantKey = { pubkey: string; privateKey: string };

/** Compressed pubkey of a private key, or null for a corrupt one. */
export function pubkeyOf(privateKey: string): string | null {
  try {
    return derivePubkey(privateKey);
  } catch {
    return null;
  }
}

/**
 * The key held in THIS browser, or null when none is unlocked. The pubkey is derived from the
 * private key, never read from the server (or the stored label): it is the expected signer of
 * every integrity check, whatever the session claims.
 */
export function useMerchantKey(): MerchantKey | null {
  const privateKey = useProfileStore((s) => s.account?.privateKey);
  return useMemo(() => {
    const pubkey = privateKey ? pubkeyOf(privateKey) : null;
    return privateKey && pubkey ? { pubkey, privateKey } : null;
  }, [privateKey]);
}

/** The private key to sign with; throws a user-facing error when the key is locked. */
export function signingKey(key: MerchantKey | null): string {
  if (!key) throw new Error("Unlock your account to sign this change");
  return key.privateKey;
}

export function useRemoveAccount() {
  const [, setAccounts] = useLocalStorage<StoredAccount[]>(ACCOUNTS_STORAGE_KEY, []);
  return useMutation({
    mutationKey: ["accounts", "remove"],
    mutationFn: async (pubkey: string) => {
      // Functional update: avoids stale closures and updates the list reactively.
      setAccounts((prev) => prev.filter((account) => account.pubkey !== pubkey));
    },
  });
}

export type LoginInput = {
  account: StoredAccount;
  passphrase: string;
};

/** The server has no account for this key (the sign-in itself was otherwise well formed). */
export class AccountNotFoundError extends Error {
  constructor() {
    super("No account found for these words and passphrase");
    this.name = "AccountNotFoundError";
  }
}

/**
 * Challenge → sign → create the session. The single sign-in path shared by login, create and
 * restore: the key never leaves the browser, only the signature does.
 */
async function signInWithKey(privateKey: string): Promise<string> {
  const pubkey = derivePubkey(privateKey);
  const { data } = await backend.post<{ nonce: string; pubkey: string; expiry: string }>(
    "/auth/challenge",
    { pubkey }
  );
  const signature = signMessage(
    // This page's own origin: the answer is useless to any other gateway.
    loginChallengeMessage(currentAudience(), data.nonce, pubkey),
    privateKey
  );
  const attempt = () =>
    signIn("credentials", { redirect: false, pubkey, signature, nonce: data.nonce });
  // A slow session request from the page load can replace the CSRF cookie mid sign-in. NextAuth
  // then answers 200 with this URL, no error and no session; the challenge is still unused.
  const csrfRejected = (r: Awaited<ReturnType<typeof attempt>>) =>
    r?.url?.includes("csrf=true") ?? false;
  let result = await attempt();
  if (csrfRejected(result)) result = await attempt();
  if (csrfRejected(result)) throw new Error("Could not sign in. Try again.");
  if (result?.error) {
    if (result.error === "Account not found") throw new AccountNotFoundError();
    throw new Error("Could not sign in. Try again.");
  }
  return pubkey;
}

export function useLoginMutation() {
  const setAccount = useProfileStore((s) => s.setAccount);
  const router = useRouter();

  return useMutation({
    mutationKey: ["login"],
    // The variables hold the passphrase: do not keep them once the form is gone.
    gcTime: 0,
    mutationFn: async ({ account, passphrase }: LoginInput) => {
      // Decrypt the mnemonic (the auth tag verifies the passphrase: a wrong one throws "Wrong
      // passphrase") and derive the privkey using the passphrase also as the 13th BIP39 word.
      const mnemonic = await decryptMnemonic(account.vault, passphrase);
      const privateKey = mnemonicToPrivateKey(mnemonic, passphrase);
      const pubkey = await signInWithKey(privateKey);
      setAccount({ username: account.username, pubkey, privateKey });
    },
    // The error is shown once, under the field: no toasts either way.
    onSuccess: () => router.push("/dashboard"),
  });
}

// Account creation is a wizard: username → seed phrase backup → check → passphrase → signed in.
// Nothing is registered or stored until the last step, because the key depends on the passphrase.
const createUsernameSchema = z.object({ username: usernameSchema });

type CreateUsernameSchema = z.infer<typeof createUsernameSchema>;

export function useCreateUsernameForm(initial = "") {
  return useForm<CreateUsernameSchema>({
    defaultValues: { username: initial },
    resolver: zodResolver(createUsernameSchema),
  });
}

const createPassphraseSchema = z
  .object({
    passphrase: newPassphraseSchema,
    confirmPassphrase: z.string(),
  })
  .refine((data) => data.passphrase === data.confirmPassphrase, {
    message: "The passphrases do not match",
    path: ["confirmPassphrase"],
  });

type CreatePassphraseSchema = z.infer<typeof createPassphraseSchema>;

export function useCreatePassphraseForm() {
  return useForm<CreatePassphraseSchema>({
    defaultValues: { passphrase: "", confirmPassphrase: "" },
    resolver: zodResolver(createPassphraseSchema),
  });
}

export type CreateAccountInput = {
  username: string;
  /** Generated client-side at the start of the wizard and already shown to the user for backup. */
  mnemonic: string;
  passphrase: string;
};

/** Registers, stores and signs in. The caller opens the dashboard (after the closing scene). */
export function useCreateAccountMutation() {
  const setAccount = useProfileStore((s) => s.setAccount);
  const [accounts, setAccounts] = useLocalStorage<StoredAccount[]>(ACCOUNTS_STORAGE_KEY, []);

  return useMutation({
    mutationKey: ["generate-account"],
    gcTime: 0, // as in login: the variables are secrets
    mutationFn: async ({ username, mnemonic, passphrase }: CreateAccountInput) => {
      // The passphrase is the 13th word: it enters the key derivation.
      const privateKey = mnemonicToPrivateKey(mnemonic, passphrase);
      const pubkey = derivePubkey(privateKey);

      // Registration is signed with the standard envelope; the signer is the body `pubkey`.
      await postSigned("/auth/register", { pubkey, username }, privateKey);

      // The mnemonic is never stored in plaintext: only encrypted with the passphrase.
      const vault = await encryptMnemonic(mnemonic, passphrase);
      setAccounts(
        accounts.some((a) => a.pubkey === pubkey)
          ? accounts
          : [...accounts, { username, pubkey, vault }]
      );

      // Same sign-in as the login page, with the key already in hand: no passphrase retyping.
      await signInWithKey(privateKey);
      setAccount({ username, pubkey, privateKey });
    },
  });
}

// Backup check during creation: the user re-types a few words of the seed phrase. The match
// against the mnemonic happens in the submit handler (the mnemonic is not part of the form).
const seedVerifySchema = z.object({
  words: z.array(z.string().trim().min(1, "Required")),
});

export type SeedVerifySchema = z.infer<typeof seedVerifySchema>;

export function useSeedVerifyForm(count: number) {
  return useForm<SeedVerifySchema>({
    defaultValues: { words: Array.from({ length: count }, () => "") },
    resolver: zodResolver(seedVerifySchema),
  });
}

const restoreAccountSchema = z.object({
  mnemonic: z.string().superRefine((value, ctx) => {
    const problem = seedPhraseProblem(value);
    if (problem) ctx.addIssue({ code: "custom", message: problem });
  }),
  // A wrong passphrase simply derives another account: no confirmation field.
  passphrase: z.string().min(1, "Enter your passphrase"),
});

type RestoreAccountSchema = z.infer<typeof restoreAccountSchema>;

export type RestoreAccountInput = RestoreAccountSchema & {
  /** Only for an account the server does not know yet ("Create it anyway"). */
  username?: string;
};

/**
 * Rebuilds an account on this device. The server is asked first (a normal sign-in): when it knows
 * the key, the account and its username come back and nothing is registered or overwritten. When
 * it does not, the mutation fails with `AccountNotFoundError` and the UI offers to check the words
 * or to create the account anyway (called again with a `username`).
 */
export function useRestoreAccountMutation() {
  const router = useRouter();
  const setAccount = useProfileStore((s) => s.setAccount);
  const [accounts, setAccounts] = useLocalStorage<StoredAccount[]>(ACCOUNTS_STORAGE_KEY, []);

  return useMutation({
    mutationKey: ["restore-account"],
    gcTime: 0, // as in login: the variables are secrets
    mutationFn: async ({ mnemonic: typed, passphrase, username }: RestoreAccountInput) => {
      const mnemonic = normalizeMnemonic(typed);
      // The passphrase is the 13th word: distinct accounts for different passphrases.
      const privateKey = mnemonicToPrivateKey(mnemonic, passphrase);
      const pubkey = derivePubkey(privateKey);

      let name: string;
      if (username) {
        // Confirmed new account: register it (signed with its own key), then sign in.
        await postSigned("/auth/register", { pubkey, username }, privateKey);
        await signInWithKey(privateKey);
        name = username;
      } else {
        await signInWithKey(privateKey); // throws AccountNotFoundError for an unknown key
        name = (await getSession())?.user.username ?? "";
      }

      const vault = await encryptMnemonic(mnemonic, passphrase);
      const stored = { username: name, pubkey, vault };
      setAccounts([...accounts.filter((a) => a.pubkey !== pubkey), stored]);
      setAccount({ username: name, pubkey, privateKey });
    },
    onSuccess: () => router.push("/dashboard"),
  });
}

export function useRestoreAccountForm() {
  return useForm<RestoreAccountSchema>({
    defaultValues: { mnemonic: "", passphrase: "" },
    resolver: zodResolver(restoreAccountSchema),
  });
}
