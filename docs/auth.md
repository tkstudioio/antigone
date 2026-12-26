# Domain `(auth)` — Authentication

**Passwordless** authentication based on Schnorr signatures over secp256k1. The private key is derived
in the browser from a BIP39 mnemonic + passphrase and **never leaves the client**. The server only knows
`{ pubkey, username }` (the `Account` entity). Merchants and the admin use the same mechanism.

## Pages

| Route      | Page (`src/app/(auth)/…`) | Component                                                                                                                                     |
| ---------- | ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `/create`  | `create/page.tsx`         | `CreateAccountWizard`: username → seed phrase → check (3 words, skippable) → passphrase → signed in                                           |
| `/login`   | `login/page.tsx`          | no account: `LoginActions` (Create / Restore); one: `AccountSignIn` (inline passphrase); several: `AccountListItem` rows + `PassphraseDialog` |
| `/restore` | `restore/page.tsx`        | one form (seed phrase, passphrase); "No account found" state: Check my words / Create it anyway (asks username)                               |

Create and restore **end signed in on `/dashboard`**: the mutation already holds the derived key, so it runs
the same challenge → `signIn` → `setAccount` path as login (`signInWithKey` in `hooks/accounts.ts`) instead of
sending the user to retype the passphrase. Errors show once, inline (no success or error toasts on login).
The seed phrase is validated on restore (`src/lib/auth/seed-phrase.ts`: word count, BIP39 wordlist and
checksum). Restore signs in first: when the server knows the key, the account and its username come back and
nothing is registered or overwritten; only an unknown key (`AccountNotFoundError`, NextAuth error
"Account not found") offers "Create it anyway", which asks for a username and registers. The brand panel of
`(auth)/layout.tsx` (`AuthPanel`, `src/components/auth-panel.tsx`) is a headline plus three short benefits.

**The coin.** On `/create` the panel shows a coin struck as the wizard advances (`KeyCoin`,
`src/components/key-coin.tsx`): each finished step engraves a quarter of its Greek key border and fills the
medallion, and its 12 beads light with the 12 words. On mobile a small one sits next to the stepper. The wizard
reports its step through `src/stores/create-stage.ts` (a number only, never the username or the words). When the
account exists, `AccountCreatedScene` completes the coin over the full screen and then opens `/dashboard`
(2.6 s; 1.2 s without motion): `useCreateAccountMutation` itself does not navigate. All motion is CSS, off under
`prefers-reduced-motion`.

`(auth)/layout.tsx` also redirects signed-in users to `/dashboard`. After login the user lands on
`/dashboard` (`(merchant)/dashboard`: `PaymentsHome`: the account setup (`MerchantSetup`) until it is done, then the summary and the merchant's `PaymentsTable`, see [merchant.md](./merchant.md); sign out
lives in the user menu of the `AppShell`). `UnlockDialog` (in `AppProviders`, shown on the merchant and admin pages only) restores the in-memory key after a
reload or after 15 minutes without activity (the key is only ever in memory); see [auth/keys-vault.md](./auth/keys-vault.md).

### Client to API

| Action          | Hook (`src/hooks/accounts.ts`)               | Endpoint                                                                     |
| --------------- | -------------------------------------------- | ---------------------------------------------------------------------------- |
| Create account  | `useCreateAccountMutation`                   | `POST /api/auth/register` (`postSigned`), then challenge + `signIn`          |
| Restore account | `useRestoreAccountMutation`                  | challenge + `signIn` first; `POST /api/auth/register` only for a new account |
| Login           | `useLoginMutation`                           | `POST /api/auth/challenge`, then NextAuth `signIn("credentials")`            |
| Sign out        | `AppShell` user menu (`clear()` + `signOut`) | NextAuth `signout`                                                           |

Local accounts (`useAccountsList`, `useRemoveAccount`) only touch `localStorage`. Login signs
`loginChallengeMessage(audience, nonce, pubkey)` (domain-tagged, bound to the page's origin). A sign-in NextAuth drops for a stale CSRF cookie (HTTP 200,
`csrf=true` in the URL, no session) is sent once more with the same unused challenge (`signInWithKey`).

## Server pieces

| Piece            | Path                                                                                                                                                                                  |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Challenge        | `src/app/api/auth/challenge/route.ts`                                                                                                                                                 |
| Register         | `src/app/api/auth/register/route.ts` (`signedRoute`, signer `body-pubkey`)                                                                                                            |
| Login (NextAuth) | `src/app/api/auth/[...nextauth]/route.ts` + `src/lib/auth-options.ts`                                                                                                                 |
| Session guards   | `src/lib/auth/session.ts` (`requireSessionRoute`, `requireAdminRoute`)                                                                                                                |
| Signed mutations | `src/lib/auth/signed-route.ts` (`signedRoute`), evidence in `src/lib/backend/signed-action-record.ts`                                                                                 |
| Audience         | `src/lib/auth/audience.ts` (`currentAudience`: the origin requests are signed for, `APP_URL` on the server; `evidenceAudiences`: also the previous origins, for stored evidence only) |
| Input formats    | `src/validators/index.ts`: `pubkeySchema`, `usernameSchema` ([rule](#usernames))                                                                                                      |
| Rate limit       | `src/lib/auth/rate-limit.ts` (`rateLimit`, `clientIp`; in-memory, best effort, per client IP)                                                                                         |
| Page/API gate    | `src/proxy.ts`                                                                                                                                                                        |
| Admin key        | `src/lib/backend/admin-key.ts` (`getAdminPubkey()`), `pnpm derive:pubkey` (`src/scripts/derive-pubkey.ts`)                                                                            |
| Entities         | `Account`, `Challenge`, `SignedAction`, `SignedNonce` (`prisma/schema.prisma`)                                                                                                        |
| Piece            | Path                                                                                                                                 |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Challenge        | `src/app/api/auth/challenge/route.ts`                                                                                                |
| Register         | `src/app/api/auth/register/route.ts` (`signedRoute`, signer `body-pubkey`)                                                           |
| Login (NextAuth) | `src/app/api/auth/[...nextauth]/route.ts` + `src/lib/auth-options.ts`                                                                |
| Session guards   | `src/lib/auth/session.ts` (`requireSessionRoute`, `requireAdminRoute`)                                                               |
| Signed mutations | `src/lib/auth/signed-route.ts` (`signedRoute`), evidence in `src/lib/backend/signed-action-record.ts`                                |
| Input formats    | `src/validators/index.ts`: `pubkeySchema`, `usernameSchema` ([rule](#usernames))                                                     |
| Rate limit       | `src/lib/auth/rate-limit.ts` (`consumeRateLimit`: per instance and shared in Postgres, fails open; `clientIp`), [ddos.md](./ddos.md) |
| Page/API gate    | `src/proxy.ts`                                                                                                                       |
| Admin key        | `src/lib/backend/admin-key.ts` (`getAdminPubkey()`), `pnpm derive:pubkey` (`src/scripts/derive-pubkey.ts`)                           |
| Entities         | `Account`, `Challenge`, `SignedAction` (`prisma/schema.prisma`)                                                                      |

Session shape: `{ pubkey, username, isAdmin }` (`session.user`).

### Usernames

`usernameSchema` NFKC-normalizes, trims and collapses inner whitespace, then requires 2..32 characters out of
ASCII and accented Latin letters (up to U+017F), digits, space, `.`, `_` and `-`: other alphabets and invisible
characters are refused, so a name cannot imitate another one with look-alikes. The role and brand names in
`RESERVED_USERNAMES` are refused too, ignoring case, spaces and punctuation. The rule applies at registration
only: accounts created before it keep their name. The merchant's display name (`merchantSettingsSchema`) only
loses control and invisible format characters.

## Page gate (`src/proxy.ts`)

- `/dashboard`, `/settings`, `/api-keys`, `/webhooks`, `/payments` (and sub-paths): any session.
- `/wallet` is gated the same way (it is in the matcher).
- An admin session is not a merchant: the merchant paths above redirect it to `/admin/disputes`
  (the admin wallet is `/admin/wallet`), and the `(auth)` layout sends a signed-in admin there and
  a merchant to `/dashboard`. Login pushes `/dashboard`, so the proxy lands each role on its own area.
- `/admin` (and sub-paths): session with `isAdmin`.
- Unauthenticated or non-admin → redirect to `/login`.
- Everything else is public: `/`, `/login`, `/create`, `/restore`, `/pay/*`, `/docs/*`.
- `/api/*` is not session-gated here: each route does its own auth. The proxy only requires the three
  signature headers on every mutating `/api/*` request, fail-closed, except the login endpoints and
  the public API `/api/v1/*` (Bearer API-key auth in each route, Phase 2).
  `signedRoute` then enforces the audience (the request must be signed for this gateway's origin), the nonce format, a 32 KiB default JSON body cap, the pubkey format and
  (public `body-pubkey` routes) a per-IP rate limit
  before anything is stored (see [auth/flows.md](./auth/flows.md)).

## Sub-flows (L3)

- **[auth/flows.md](./auth/flows.md)** — register, challenge, login, session, signed requests.
- **[auth/keys-vault.md](./auth/keys-vault.md)**: passphrase, local vault, lock (idle, reload) and unlock.

## Independence from Arkade

Login and session do not depend on the Arkade operator: challenge/`signIn` verify signature and nonce
against the DB only.

## Admin identity

`ADMIN_PUBKEY` (server-only env, **public** value) is the platform admin's 33-byte compressed secp256k1
pubkey, hex. `getAdminPubkey()` reads and validates it (hex, 33 bytes, valid curve point), memoized; a
missing or invalid value logs an error and **disables admin** (nobody gets `isAdmin`).

The **server never holds the admin's mnemonic, passphrase or private key**. The admin logs in like any
user with the identity whose pubkey is `ADMIN_PUBKEY`; `isAdmin` is "session pubkey equals
`ADMIN_PUBKEY`". That key, in either parity (`02…` / `03…`), can never be a merchant
([auth/flows.md](./auth/flows.md)).

**Deriving `ADMIN_PUBKEY`.** Instance operators derive it locally, without putting the mnemonic on the
server: `DERIVE_MNEMONIC="…" DERIVE_PASSPHRASE="…" pnpm derive:pubkey`. The secrets are read only from
the environment of that invocation (never from `.env`) and are never stored.
