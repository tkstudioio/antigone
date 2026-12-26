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

**New passphrases** (`/create`, `newPassphraseSchema` over `passphraseProblem`,
`src/lib/auth/passphrase.ts`) need at least 12 characters, must not be only numbers, must not repeat
themselves and must not be a common word with a few characters added. Signing in, unlocking and
restoring never apply the rule: an existing passphrase, however weak, is part of the key, and refusing
it would lock its funds away. Restore's "Create it anyway" only warns about a weak one.

**Stored iteration count.** The count is read from the vault, so `decryptMnemonic` accepts only an
integer from 600,000 (the lowest this app ever wrote) to 10,000,000; anything else is "damaged" and is
restored from the seed phrase.

The passphrase is **never persisted**, and the login, create and restore mutations drop it as soon as
their form is gone (`gcTime: 0`). After unlocking, **only the derived private key** is kept
(never the mnemonic in cleartext).

## Local storage

- **`localStorage`** key `"accounts"`: array of **`StoredAccount`** (`src/types/account.ts`):
  `{ username, pubkey, vault: { ciphertext, iv, salt, iterations } }`. No mnemonic in cleartext, no
  passphrase.
- **In memory** (profile store, `src/stores/profile.ts`): **`UnlockedAccount`**
  `{ username, pubkey, privateKey }`. It is never written to `sessionStorage`, `localStorage` or
  IndexedDB.
- Earlier versions cached the `UnlockedAccount` in `sessionStorage` (`"unlocked-account"`): loading
  the profile store deletes such an entry, unread.

The server only knows `{ pubkey, username }` (entity `Account`): it neither receives nor stores
mnemonics, passphrases or private keys.

## Lock and unlock

The key is dropped from memory (`clear()` of the profile store) by:

- a **reload** or closing the tab. Each tab unlocks on its own;
- **15 minutes without activity** in the tab (`IDLE_LOCK_MS`, `startIdleLock` in
  `src/lib/auth/idle-lock.ts`): pointer, key, wheel and touch events count, coming back to the tab does
  not. A computer that slept past the limit locks at the first event;
- **sign out**, in this tab or another one (NextAuth tells the other tabs), and an expired session. A
  session that cannot be read (offline) counts as ended.

When the key goes, `useWalletAutoInit` clears the wallet store, which **disposes** the SDK wallet (its
background renewals hold the key), and the Lightning session stops. While locked nothing renews coins
or claims Lightning payments: a paid Lightning invoice must be claimed within ~2 h
([../wallet/lightning.md](../wallet/lightning.md)).

`UnlockDialog` (`src/components/unlock-dialog.tsx`, mounted globally in `AppProviders`) runs when the
NextAuth session is authenticated. Every comparison uses the pubkey **derived from the private key**
(`pubkeyOf`), never the stored `pubkey` label:

- **Key in memory, same identity as the session**: nothing to do.
- **Key in memory, different identity** (the session pubkey is not the unlocked key's): a
  non-dismissable "Identity mismatch" dialog offers to unlock the session's account (when it is on
  this device; this clears the in-memory key) or to sign out. It never proceeds silently.
- **No key in memory** (reload, new tab, idle lock): the dialog asks for the passphrase, decrypts the
  vault, re-derives the key, checks that it derives the session pubkey and calls `setAccount`. It cannot
  be dismissed: the alternative is "Sign out".
- **No local account matches the session** (account removed from this device, or signed in elsewhere):
  a non-dismissable dialog says the account is not on this device, with "Restore from seed phrase" and
  "Sign out". Both sign out first (the `(auth)` pages redirect signed-in users), then go to `/restore` or
  `/login`.

Hooks read the key through `useMerchantKey()` (`src/hooks/accounts.ts`): `{ pubkey, privateKey }`
with the derived pubkey, or `null` while locked. Signed mutations (`signingKey(key)` → `postSigned`)
are unavailable until the account is unlocked, and every integrity check expects that pubkey as the
signer (see [../merchant.md](../merchant.md)).

> **Security:** a script running on the page while the account is unlocked can still read the key from
> memory; the content security policy ([../security-headers.md](../security-headers.md)) and the idle lock
> narrow that, they do not remove it. JavaScript cannot wipe a string: after a lock the app
> no longer uses the key, and the browser frees it once nothing refers to it (a chat message sent just
> before keeps a reference for some minutes).

> **Technical debt:** offline brute-force of the vault remains theoretically possible if the
> passphrase is weak (mitigated by the 600k PBKDF2 iterations and the rule for new passphrases). Argon2id
> would cost an attacker far more, but needs a new dependency and a versioned vault format.
