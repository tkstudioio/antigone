# Keys, passphrase and local vault

The private key is derived in the browser from a BIP39 mnemonic **plus a passphrase** chosen by the
user (BIP84 path `m/84'/0'/0'/0/0`, `mnemonicToPrivateKey(mnemonic, passphrase)` in
`src/lib/utils.ts`) and **never leaves the client**.

## Passphrase (13th word): dual role

The passphrase plays **two roles with a single secret**:

1. **BIP39 13th word**: it feeds into `mnemonicToSeedSync(mnemonic, passphrase)`, thus changing the
   derived key. A stolen mnemonic on its own is useless (it derives a different pubkey); a different
   mnemonic + passphrase gives a distinct account.
2. **Encryption key**: PBKDF2-SHA256 (600k iterations) derives the AES-GCM-256 key that encrypts the
   mnemonic before it is saved. See `src/lib/auth/vault.ts` (`encryptMnemonic`/`decryptMnemonic`).

The passphrase is **never persisted**. After unlocking, **only the derived private key** is kept
(never the mnemonic in cleartext).

## Local storage

- **`localStorage`** key `"accounts"`: array of **`StoredAccount`** (`src/types/account.ts`):
  `{ username, pubkey, vault: { ciphertext, iv, salt, iterations } }`. No mnemonic in cleartext, no
  passphrase.
- **In memory** (profile store, `src/stores/profile.ts`): **`UnlockedAccount`**
  `{ username, pubkey, privateKey }`.
- **`sessionStorage`** key `"unlocked-account"`: cache of the `UnlockedAccount` to survive reloads in
  the same tab (`src/lib/auth/session-vault.ts`).

The server only knows `{ pubkey, username }` (entity `Account`): it neither receives nor stores
mnemonics, passphrases or private keys.

## Unlock after reload

The tab cache is written by `setAccount` (login and manual unlock alike) and cleared by `clear()`
(sign out).

`UnlockDialog` (`src/components/unlock-dialog.tsx`, mounted globally in `AppProviders`) runs when the
NextAuth session is authenticated. Every comparison uses the pubkey **derived from the private key**
(`pubkeyOf`), never the stored `pubkey` label:

- **Key in memory, same identity as the session**: nothing to do.
- **Key in memory, different identity** (the session pubkey is not the unlocked key's): a
  non-dismissable "Identity mismatch" dialog offers to unlock the session's account (when it is on
  this device; this clears the in-memory key) or to sign out. It never proceeds silently.
- **Cache matches the session pubkey** (reload or navigation with the tab open): the account is
  rehydrated silently, no passphrase prompt, no dialog flash.
- **No valid cache** (new tab, browser restarted, or cache of another account): the dialog asks for
  the passphrase, decrypts the vault, re-derives the key, checks that it derives the session pubkey
  and calls `setAccount`. It cannot be dismissed: the alternative is "Sign out".
- **No local account matches the session** (account removed from this device, or signed in elsewhere):
  a non-dismissable dialog says the account is not on this device, with "Restore from seed phrase" and
  "Sign out". Both sign out first (the `(auth)` pages redirect signed-in users), then go to `/restore` or
  `/login`.
- On `unauthenticated` (logout, expired session) the tab cache is cleared.

Hooks read the key through `useMerchantKey()` (`src/hooks/accounts.ts`): `{ pubkey, privateKey }`
with the derived pubkey, or `null` while locked. Signed mutations (`signingKey(key)` → `postSigned`)
are unavailable until the account is unlocked, and every integrity check expects that pubkey as the
signer (see [../merchant.md](../merchant.md)).

> **Security:** the private key sits in `sessionStorage` in cleartext, scoped to the tab, never sent
> to the server, deleted when the tab closes. The exposure is equivalent to what already exists in
> memory, plus being readable from storage while the tab is open (XSS risk limited to the tab
> session). Encrypting it would add no real protection (the key would live in the same JS context).
> The cleartext mnemonic is never persisted.

> **Technical debt:** offline brute-force of the vault remains theoretically possible if the
> passphrase is weak (mitigated by the 600k PBKDF2 iterations; consider Argon2id).
