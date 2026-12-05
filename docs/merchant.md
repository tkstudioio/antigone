# Domain `(merchant)` — Merchant dashboard

The merchant area behind a session (`src/proxy.ts` redirects to `/login` otherwise). Phase 1 covers
the layout, the settings (payout address, display name, webhook) and, in Task 1.6, API keys.

## Pages

`src/app/(merchant)/layout.tsx` wraps every page in `MerchantSidebar` (Dashboard, Settings, Webhooks,
API keys, sign out).

| Route        | Page                 | Component                                                        |
| ------------ | -------------------- | ---------------------------------------------------------------- |
| `/dashboard` | `dashboard/page.tsx` | `DashboardWelcome` (placeholder until Phase 2)                   |
| `/settings`  | `settings/page.tsx`  | `MerchantSettingsForm`: display name + payout address            |
| `/webhooks`  | `webhooks/page.tsx`  | `WebhookSettingsCard`: webhook URL, reveal and rotate the secret |
| `/api-keys`  | `api-keys/page.tsx`  | `ApiKeysTable` + `CreateApiKeyDialog`, revoke via `AlertDialog`  |

## Entities

`Merchant` (`merchant` table): `pubkey` (PK, FK `Account`), `displayName`, `payoutAddress` (Arkade
address), `webhookUrl?`, `webhookSecretEnc?`, `settingsActionId` (FK `SignedAction`), `suspendedAt?`.
The row is created by the first `PUT` (upsert); a merchant with no row sees an empty form and a hint
that a payout address is required before accepting payments.

## Signed settings and the integrity check

Every settings change is a **signed action** by the merchant key (`PUT /api/merchant/settings`
through `signedRoute`, signer `session`). The signed body is the **whole** settings state
(`merchantSettingsSchema`: `displayName` 1..64, `payoutAddress` valid Arkade address for the
configured network, `webhookUrl` `https:` or `http:` only for `localhost`/`127.0.0.1`, or `null`), so
both pages send all fields on every save. The handler stores the columns and points
`settingsActionId` at the evidence row.

An API-key leak or a malicious server must not be able to redirect payouts unnoticed, so the client
never trusts the stored columns:

- `GET /api/merchant/settings` returns the stored columns **and** the signed action record.
- `useMerchantSettings` re-runs `verifyMerchantSettings(record, merchantPubkey)` in the browser
  (`src/lib/merchant/settings.ts`, no server-only imports): signer is the merchant, method `PUT`, path
  `/api/merchant/settings`, body hash, Schnorr signature, body parses with `merchantSettingsSchema`.
- `checkMerchantSettingsIntegrity(stored, record, merchantPubkey)` compares `displayName`,
  `payoutAddress` and `webhookUrl` against the **signed** body. Any failed verification or mismatch
  shows `SettingsIntegrityBanner` (destructive alert).
- `settingsFormPrefill(stored, record, pubkey)` decides what may pre-fill the forms. Only a
  **verified signed body** ever does: on a mismatch the form shows the signed values and the banner
  says so (saving re-signs them and overwrites the tampered row). When the record is forged or
  missing (`unverified`) nothing is pre-filled, the banner reads "Signature invalid: re-enter your
  settings" and lists the stored values read-only as untrusted "what the server claims"; the
  Webhooks page asks to re-enter the settings first.

The checkout page (Phase 2) must apply the same rule to the payout address.

## Webhook secret

`whsec_` + 32 random bytes (base64url), created the first time `webhookUrl` is set, stored only
encrypted (`webhookSecretEnc`, AES-256-GCM with `AT_REST_KEY`, `src/lib/crypto/symmetric.ts`).
Clearing the URL keeps the secret (no surprise rotation). It is revealed only by the session `GET`
and replaced by a signed `POST` (rotate, refused with 409 when no URL is set).

## Resource to endpoint to backend

| Resource      | Hook (`src/hooks/merchant.ts`)                        | Endpoint                                           | Backend                                          |
| ------------- | ----------------------------------------------------- | -------------------------------------------------- | ------------------------------------------------ |
| Read settings | `useMerchantSettings` (`useMerchantSettingsQuery`)    | `GET /api/merchant/settings` (session)             | `getMerchantSettings` (`query-merchant.ts`)      |
| Save settings | `useSaveMerchantSettings` (`requestSigned("PUT", …)`) | `PUT /api/merchant/settings` (signed)              | `saveMerchantSettings` (`mutations-merchant.ts`) |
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
and checks the prefix of the network (`tark` for mutinynet, `ark` for mainnet); `addressToScript`
returns the hex `pkScript` (used by the payment contract in Phase 2). Onchain addresses are rejected.

## Environment

`AT_REST_KEY` (32 random bytes, base64) encrypts secrets at rest. It protects stored webhook secrets
only; the server holds no key that can move funds.
