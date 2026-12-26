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
`src/lib/auth/passphrase.ts`) need at least 12 characters, must not be only numbers or repeat
themselves, and must reach a rough estimate of 44 bits, which is four unrelated dictionary words. The
estimate knows the 2048 BIP39 words and about 50 fragments that guessing lists start from
(`password`, `qwerty`, `liverpool`, …), also spelled with digits and symbols (`Passw0rd2024!`);
every other character counts for itself. It does not know names, dates or other languages, so it is a
floor and not a guarantee. Signing in, unlocking and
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
  not. A computer that slept past the limit, or a clock set back by more than a minute, locks at the
  first event;
- **sign out**, in this tab or another one (NextAuth tells the other tabs), and an expired session.

**Holds.** Two things are meant to be waited for hands off, so they defer the idle lock
(`holdIdleLock`) until they expire, and never past 45 minutes from the last activity
(`IDLE_HOLD_MAX_MS`): the live QR of **New payment**, while that dialog is open, and a Lightning
invoice, from its creation to 2 minutes past its expiry even with the dialog closed (its payment is
claimed only while the key is unlocked). Locking or signing out drops every hold.

**A session that cannot be read ends nothing.** NextAuth's client reports a failed request as "no
session", and never asks again by itself. On `unauthenticated`, `KeyLock`
(`src/components/unlock-dialog.tsx`, mounted on every page) therefore reads `/api/auth/session` itself
(`settleSession`, `src/lib/auth/session-check.ts`): only a 200 with an empty session means signed out,
which drops the key and sends a page behind a session to `/login`. Any failure keeps the key (the idle
lock still bounds it) and asks again on `online`, on `focus` and every 10 seconds; once the server
answers with a session, NextAuth is told to read it again.

When the key goes, `useWalletAutoInit` clears the wallet store: the wallet disappears from the page at
once and is torn down in order (`tearDown`, `src/stores/wallet.ts`): the Lightning session stops (a
claim in flight finishes), then sends and renewals in flight finish, both within 90 seconds
(`DRAIN_TIMEOUT_MS`), then the SDK wallet is **disposed** and can no longer rebuild the managers that
hold the key. While locked nothing renews coins or claims Lightning payments: a paid Lightning invoice
must be claimed within ~2 h ([../wallet/lightning.md](../wallet/lightning.md)).

`UnlockDialog` (`src/components/unlock-dialog.tsx`, mounted in `AppProviders`) shows only on the pages
behind a session (`isGatedPath`, `src/lib/auth/gated-paths.ts`, the paths `src/proxy.ts` gates) and only when
the NextAuth session is authenticated: `/`, `/docs` and `/pay/*` never ask for the passphrase. Every comparison uses the pubkey **derived from the private key**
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
