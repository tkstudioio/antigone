# Domain `(merchant)` — Merchant dashboard

The merchant area behind a session (`src/proxy.ts` redirects to `/login` otherwise). Phase 1 covers
the layout, the settings (payout address, display name, webhook) and, in Task 1.6, API keys.

## Pages

`src/app/(merchant)/layout.tsx` wraps every page in `MerchantSidebar` (Dashboard, Settings, Webhooks,
API keys, sign out).

| Route        | Page                 | Component                                                        |
| ------------ | -------------------- | ---------------------------------------------------------------- |
| `/dashboard` | `dashboard/page.tsx` | `DashboardWelcome` (placeholder until Phase 2)                   |
| `/settings`  | `settings/page.tsx`  | `MerchantSettingsForm`: display name + payout address (signed)   |
| `/webhooks`  | `webhooks/page.tsx`  | `WebhookSettingsCard`: webhook URL, reveal and rotate the secret |
| `/api-keys`  | `api-keys/page.tsx`  | `ApiKeysTable` + `CreateApiKeyDialog`, revoke via `AlertDialog`  |

## Entities

`Merchant` (`merchant` table): `pubkey` (PK, FK `Account`), `displayName`, `payoutAddress` (Arkade
address), `webhookUrl?`, `webhookSecretEnc?`, `settingsActionId` (FK `SignedAction`),
`webhookActionId?` (FK `SignedAction`), `suspendedAt?`. The row is created by the first settings
`PUT` (upsert); a merchant with no row sees an empty form and a hint that a payout address is
required before accepting payments.

## Signed settings, signed webhook and the integrity check

Two independent **signed actions** by the merchant key (`signedRoute`, signer `session`), each with
its own evidence column:

| Action   | Endpoint                     | Signed body (schema)                                                                                                          | Evidence           |
| -------- | ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| Settings | `PUT /api/merchant/settings` | `{ displayName, payoutAddress }` (`merchantSettingsSchema`: name 1..64, Arkade address of the configured network)             | `settingsActionId` |
| Webhook  | `PUT /api/merchant/webhook`  | `{ webhookUrl: string \| null }` (`merchantWebhookSchema`: `https:`, or `http:` only for `localhost`/`127.0.0.1`; null = off) | `webhookActionId`  |

They are split because the settings evidence is what the checkout (Phase 2) shows buyers to prove
the payout address; it must never reveal the webhook URL. The webhook `PUT` answers 409 when the
merchant has no settings row yet. Each handler stores its columns and points its evidence column at
the request's `SignedAction` row.

An API-key leak or a malicious server must not be able to redirect payouts unnoticed, so the client
never trusts the stored columns **nor the pubkey the server reports**:

- `GET /api/merchant/settings` returns the stored columns **and** both signed records
  (`settingsAction`, `webhookAction`).
- The expected signer is the key held in **this browser**: `useMerchantKey()` (`src/hooks/accounts.ts`)
  returns `{ pubkey, privateKey }` with the pubkey **derived from the private key**, or `null` when
  no key is unlocked. The session pubkey is only compared with it.
- `settingsFormPrefill` / `webhookFormPrefill(stored, record, { browserPubkey, sessionPubkey })`
  (`src/lib/merchant/settings.ts`, no server-only imports) decide what may pre-fill each form:
  - `locked` (no unlocked key) → nothing pre-filled, banner "Unlock your key to verify";
  - `identity-mismatch` (session pubkey ≠ browser pubkey) → nothing pre-filled, destructive
    "Identity mismatch" banner, save disabled;
  - `none` → empty form (no settings row; for the webhook: no URL and no action);
  - otherwise `verifyMerchantSettings` / `verifyMerchantWebhook` re-verify the record against the
    browser pubkey (method `PUT`, path, body hash, Schnorr signature, body parses with the schema):
    `ok` pre-fills the signed body; `mismatch` (stored columns differ) pre-fills the **signed** body
    and says so (saving re-signs it and overwrites the tampered row); `unverified` (forged or
    missing record, e.g. a stored URL without a webhook action) pre-fills nothing and lists the
    stored values read-only as untrusted "what the server claims".
- `SettingsIntegrityBanner` renders every non-`ok` state on the Settings and Webhooks pages.
- `UnlockDialog` compares the pubkey derived from the unlocked key with the session pubkey; when
  they differ it shows an "Identity mismatch" dialog (unlock the right account, or sign out) instead
  of proceeding. The dashboard's `AccountPubkeyCard` shows the browser's key.

**Known limit (rollback):** the browser cannot detect the server serving an **older**, validly
signed settings or webhook record; detection is planned for Phase 2.

The checkout page (Phase 2) must apply the same rule to the payout address.

## Webhook secret

`whsec_` + 32 random bytes (base64url), created by the first webhook `PUT` that sets a URL, stored
only encrypted (`webhookSecretEnc`, AES-256-GCM with `AT_REST_KEY`, `src/lib/crypto/symmetric.ts`).
A webhook `PUT` with `null` keeps the secret (no surprise rotation). It is revealed only by the
session `GET` and replaced by a signed `POST` (rotate, refused with 409 when no URL is set).

## Resource to endpoint to backend

| Resource      | Hook (`src/hooks/merchant.ts`)                        | Endpoint                                           | Backend                                          |
| ------------- | ----------------------------------------------------- | -------------------------------------------------- | ------------------------------------------------ |
| Read settings | `useMerchantSettings` (`useMerchantSettingsQuery`)    | `GET /api/merchant/settings` (session)             | `getMerchantSettings` (`query-merchant.ts`)      |
| Save settings | `useSaveMerchantSettings` (`requestSigned("PUT", …)`) | `PUT /api/merchant/settings` (signed)              | `saveMerchantSettings` (`mutations-merchant.ts`) |
| Save webhook  | `useSaveMerchantWebhook` (`requestSigned("PUT", …)`)  | `PUT /api/merchant/webhook` (signed)               | `saveMerchantWebhook` (`mutations-merchant.ts`)  |
| Reveal secret | `useRevealWebhookSecret`                              | `GET /api/merchant/webhook-secret`                 | `getWebhookSecret` (`query-merchant.ts`)         |
| Rotate secret | `useRotateWebhookSecret` (`postSigned`)               | `POST /api/merchant/webhook-secret`                | `rotateWebhookSecret` (`mutations-merchant.ts`)  |
| List keys     | `useApiKeysQuery` (`src/hooks/api-keys.ts`)           | `GET /api/merchant/api-keys` (session)             | `listApiKeys` (`query-api-keys.ts`)              |
| Create key    | `useCreateApiKey` (`postSigned`)                      | `POST /api/merchant/api-keys` (signed)             | `createApiKey` (`mutations-api-keys.ts`)         |
| Revoke key    | `useRevokeApiKey` (`postSigned`)                      | `POST /api/merchant/api-keys/[id]/revoke` (signed) | `revokeApiKey` (`mutations-api-keys.ts`)         |

## API keys

`ApiKey` (`api_key` table): `id`, `merchantPubkey` (FK `Account`), `prefix` (unique), `hash`, `name`,
`createdAt`, `lastUsedAt?`, `revokedAt?`. The secret is `sk_` + 32 random bytes (base64url), `prefix`
is its first 12 characters (the lookup handle) and `hash` its sha256 hex. **Only the hash is stored**;
the secret is returned once by the create `POST` and shown once in the dialog (copy button, "you
won't see it again"). The signed create body is just `{ name }` (1..64), so the stored
`SignedAction` evidence never holds a secret. Only an account session is needed to create a key
(settings may come later; Phase 2 enforces them at payment creation). At most 10 active keys per
merchant (409 beyond that). Revoke is idempotent (the first `revokedAt` is kept) and answers 404 for
an unknown id or another merchant's key. The list never returns `hash`.

**Auth rule for `/api/v1`** (`authenticateApiKey(authorization)` in `src/lib/api-keys.ts`): parse
`Authorization: Bearer sk_…`, look up by prefix, compare the sha256 with `timingSafeEqual`. It returns
`null` for a missing/malformed header, unknown prefix, wrong secret or revoked key (route answers
401); `{ merchantPubkey, suspended: true }` for a key of a suspended merchant (route answers 403, and
`lastUsedAt` is not touched); otherwise `{ merchantPubkey, suspended: false }` and `lastUsedAt` is
updated.

## Arkade addresses

`src/lib/ark/address.ts`: `isArkadeAddress(value, network)` decodes with the SDK's `ArkAddress.decode`
and checks the address version (0) and the prefix of the network (`tark` for mutinynet, `ark` for
mainnet); `addressToScript`
returns the hex `pkScript` (used by the payment contract in Phase 2). Onchain addresses are rejected.

## Environment

`AT_REST_KEY` (32 random bytes, base64) encrypts secrets at rest. It protects stored webhook secrets
only; the server holds no key that can move funds.
