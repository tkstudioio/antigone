# Domain `(admin)` — Gateway owner area

The gateway owner is the **admin** and also the dispute **arbiter**: the `ADMIN_PUBKEY` env value
(public key only, see `src/lib/backend/admin-key.ts`) is both the `isAdmin` check at login and the
arbiter key every payment contract will carry. The server never holds the matching private key.

Built so far: fee percentage and signed fee address (Task 2.4). Disputes, verdicts and the merchant
list come with the later admin tasks.

## Pages

`src/app/(admin)/layout.tsx` is a bare layout and the second gate: `src/proxy.ts` redirects
non-admin sessions to `/login`, and the layout calls `notFound()` unless the session has `isAdmin`.

| Route             | Page                      | Component                                                       |
| ----------------- | ------------------------- | --------------------------------------------------------------- |
| `/admin/settings` | `admin/settings/page.tsx` | `AdminSettingsForm`: fee in basis points + fee address (signed) |

## Entities

`Setting` (`setting` table): one row, `id = 1`. `feeBps` (integer, 0..1000 = 0..10%),
`feeAddressActionId?` (FK `SignedAction`). The fee **address is not a column**: it exists only in
the body of the signed action the row points at, so there is nothing that can drift from the
evidence.

## Signed fee settings and the integrity check

`PUT /api/admin/settings` is a signed action (`signedRoute`, signer `admin`) with body
`{ feeBps, feeAddress }` (`adminSettingsSchema`: `feeBps` an integer 0..1000, `feeAddress` an Arkade
address of the configured network). Every save sends both fields; the request's `SignedAction` row
becomes `feeAddressActionId`.

- `verifyFeeAddress(action, arbiterPubkey)` (`src/lib/fee-address.ts`, no server-only imports) is
  `ok` only for a `PUT /api/admin/settings` record signed by exactly `arbiterPubkey` whose body hash,
  Schnorr signature and schema check out; it returns `{ feeAddress, feeScript }` (`feeScript` =
  `addressToScript`, hex `5120…`). `verifyFeeSettings` returns the whole signed body. Whether the
  address' server key equals the operator's signer key is checked by the checkout (needs operator
  info), not here.
- The admin page re-verifies the record in the browser against the key held in **this browser**
  (`feeFormPrefill`, same `signedPrefill` machinery and `SettingsIntegrityBanner` as the merchant
  settings, see [merchant.md](merchant.md)); the form is pre-filled from the verified signed body only.
- `getFeeConfig()` (`src/lib/backend/query-settings.ts`) re-verifies the stored action against
  `ADMIN_PUBKEY` on every call and takes `feeBps` from the **signed body**. It throws
  `GatewayNotConfiguredError` when there is no row, no action, no `ADMIN_PUBKEY`, or the action no
  longer verifies. Payment creation (Task 2.5) uses it.
- `checkArbiter` / `readArbiterPin` (`src/lib/arbiter-pin.ts`, ported from Antigone) is the
  trust-on-first-use pin of the arbiter pubkey in `localStorage`; the checkout blocks paying when
  the arbiter changed and the user has not acknowledged it.

## Resource → endpoint → backend

| Resource            | Endpoint                  | Auth                   | Backend                                                                  |
| ------------------- | ------------------------- | ---------------------- | ------------------------------------------------------------------------ |
| Fee settings (read) | `GET /api/admin/settings` | admin session          | `getSettingsRow` (`query-settings.ts`): `{ settings, feeAddressAction }` |
| Fee settings (save) | `PUT /api/admin/settings` | signed, signer `admin` | `saveAdminSettings` (`mutations-settings.ts`), then `getSettingsRow`     |
| Public config       | `GET /api/public/config`  | none (no secrets)      | `getPublicConfig`: `{ arbiterPubkey, feeAddressAction, network }`        |

`GET /api/public/config` is what a buyer's browser reads to verify a payment's fee script:
`arbiterPubkey` is `ADMIN_PUBKEY` (null when unset), `feeAddressAction` the full signed record (null
when not configured). It is a GET, so `src/proxy.ts` (which only gates mutating methods) needs no
allowlist entry.

Hooks: `src/hooks/admin.ts` (`useAdminSettings`, `useSaveAdminSettings`, `useFeeForm`).
