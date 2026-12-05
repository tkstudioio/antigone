# Domain `(auth)` — Authentication

**Passwordless** authentication based on Schnorr signatures over secp256k1. The private key is derived
in the browser from a BIP39 mnemonic + passphrase and **never leaves the client**. The server only knows
`{ pubkey, username }` (the `Account` entity). Merchants and the admin use the same mechanism.

## Pages

The UI (`(auth)/login`, `create`, `restore`) lands in Task 1.4 (Phase 1). Until then the server side
is complete: the endpoints below and the page gate in `src/proxy.ts`.

## Server pieces

| Piece            | Path                                                                                                       |
| ---------------- | ---------------------------------------------------------------------------------------------------------- |
| Challenge        | `src/app/api/auth/challenge/route.ts`                                                                      |
| Register         | `src/app/api/auth/register/route.ts` (`signedRoute`, signer `body-pubkey`)                                 |
| Login (NextAuth) | `src/app/api/auth/[...nextauth]/route.ts` + `src/lib/auth-options.ts`                                      |
| Session guards   | `src/lib/auth/session.ts` (`requireSessionRoute`, `requireAdminRoute`)                                     |
| Signed mutations | `src/lib/auth/signed-route.ts` (`signedRoute`), evidence in `src/lib/backend/signed-action-record.ts`      |
| Rate limit       | `src/lib/auth/rate-limit.ts` (in-memory, best effort)                                                      |
| Page/API gate    | `src/proxy.ts`                                                                                             |
| Admin key        | `src/lib/backend/admin-key.ts` (`getAdminPubkey()`), `pnpm derive:pubkey` (`src/scripts/derive-pubkey.ts`) |
| Entities         | `Account`, `Challenge`, `SignedAction` (`prisma/schema.prisma`)                                            |

Session shape: `{ pubkey, username, isAdmin }` (`session.user`).

## Page gate (`src/proxy.ts`)

- `/dashboard`, `/settings`, `/api-keys`, `/webhooks`, `/payments` (and sub-paths): any session.
- `/admin` (and sub-paths): session with `isAdmin`.
- Unauthenticated or non-admin → redirect to `/login`.
- Everything else is public: `/`, `/login`, `/create`, `/restore`, `/pay/*`, `/receipt/*`.
- `/api/*` is not session-gated here: each route does its own auth. The proxy only requires the three
  signature headers on every mutating `/api/*` request (except the login endpoints), fail-closed.

## Sub-flows (L3)

- **[auth/flows.md](./auth/flows.md)** — register, challenge, login, session, signed requests.

## Independence from Arkade

Login and session do not depend on the Arkade operator: challenge/`signIn` verify signature and nonce
against the DB only.

## Admin identity

`ADMIN_PUBKEY` (server-only env, **public** value) is the platform admin's 33-byte compressed secp256k1
pubkey, hex. `getAdminPubkey()` reads and validates it (hex, 33 bytes, valid curve point), memoized; a
missing or invalid value logs an error and **disables admin** (nobody gets `isAdmin`).

The **server never holds the admin's mnemonic, passphrase or private key**. The admin logs in like any
user with the identity whose pubkey is `ADMIN_PUBKEY`; `isAdmin` is "session pubkey equals
`ADMIN_PUBKEY`".

**Deriving `ADMIN_PUBKEY`.** Instance operators derive it locally, without putting the mnemonic on the
server: `DERIVE_MNEMONIC="…" DERIVE_PASSPHRASE="…" pnpm derive:pubkey`. The secrets are read only from
the environment of that invocation (never from `.env`) and are never stored.
