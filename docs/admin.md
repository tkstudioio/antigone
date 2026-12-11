# Domain `(admin)` — Gateway owner area

The gateway owner is the **admin** and also the dispute **arbiter**: the `ADMIN_PUBKEY` env value
(public key only, see `src/lib/backend/admin-key.ts`) is both the `isAdmin` check at login and the
arbiter key every payment contract will carry. The server never holds the matching private key.

Built so far: the admin shell (sidebar) and the fee percentage and signed fee address (Task 2.4), and the merchants list with suspension (Task 3.2).
Disputes and verdicts come with the later admin tasks.

## Pages

`src/app/(admin)/layout.tsx` wraps every page in the same shell as the merchant area
(`SidebarProvider` + `AdminSidebar` behind `Suspense` + `SidebarInset`) and is the second gate:
`src/proxy.ts` redirects non-admin sessions to `/login`, and `AdminGate` (inside `Suspense`, around
the page content only) calls `notFound()` unless the session has `isAdmin`. `AdminSidebar`
(`src/components/admin-sidebar.tsx`) lists the pages from its `links` array (add one entry per new
page) and signs out like the merchant sidebar.

| Route              | Page                       | Component                                                                              |
| ------------------ | -------------------------- | -------------------------------------------------------------------------------------- |
| `/admin/settings`  | `admin/settings/page.tsx`  | `AdminSettingsForm`: fee in basis points + fee address (signed)                        |
| `/admin/merchants` | `admin/merchants/page.tsx` | `AdminMerchantsTable` (`?page`): merchants, suspend/restore via `AlertDialog` (signed) |

## Merchants and suspension

`Merchant.suspendedAt` is set (or cleared) by `POST /api/admin/merchants/[pubkey]/suspend`
(`signedRoute`, signer `admin`, body `{ suspended: boolean }`, `suspendMerchantSchema`; 404 for an
unknown or malformed pubkey; 401/403 from the admin guard). A suspended merchant's API keys answer
403 on `/api/v1` (`authenticateApiKey`, [merchant.md](merchant.md#api-keys)); existing payments are
unaffected. The list (`GET /api/admin/merchants?page=N`, admin session, 20 per page, newest first)
returns `{ data, total, pageSize }` with `pubkey`, `displayName`, `payoutAddress`, `suspendedAt`,
`createdAt`, `paymentCount`.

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
  longer verifies. Payment creation (Task 2.5) uses it and **freezes** the action with the payment
  (`Payment.feeActionId`): the contract later gets that action's rate and fee address, and the
  checkout serves and verifies that same record. Changing the fee settings therefore affects only
  payments created afterwards; open checkouts keep their terms.
- `checkArbiter` / `readArbiterPin` / `trustedArbiter` (`src/lib/arbiter-pin.ts`, ported from
  Antigone) is the trust-on-first-use pin of the arbiter pubkey in `localStorage`.

### The checkout pins the arbiter key

The buyer's checkout ([checkout.md](checkout.md)) pins the arbiter key the first time a browser sees
`GET /api/public/config`, **before** that key is used for anything, and from then on verifies every
contract's `arbiterPk` and the fee action's signature against the **pinned** key, never against the
key the server reports. If the reported key differs from the pin, the checkout blocks payment with
both keys shown (`arbiter` stage); storage that cannot hold a pin blocks too.

Why: the arbiter key is baked into every contract and is the only key that can decide a dispute,
and it is also the key that signs the fee address. A server that quietly swapped `ADMIN_PUBKEY`
could otherwise sign its own fee address and arbitrate disputes in its own favor. TOFU does not
protect a browser's very first visit, but a swap after that is visible.

Consequence for the owner: **rotating `ADMIN_PUBKEY` blocks every returning buyer's browser** until
the user acknowledges the new key (`acknowledgeArbiter`; there is no acknowledgement UI in the
checkout yet). Treat the arbiter key as long-lived.

## Resource → endpoint → backend

| Resource            | Endpoint                                     | Auth                   | Backend                                                                                           |
| ------------------- | -------------------------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------- |
| Fee settings (read) | `GET /api/admin/settings`                    | admin session          | `getSettingsRow` (`query-settings.ts`): `{ settings, feeAddressAction }`                          |
| Fee settings (save) | `PUT /api/admin/settings`                    | signed, signer `admin` | `saveAdminSettings` (`mutations-settings.ts`), then `getSettingsRow`                              |
| Public config       | `GET /api/public/config`                     | none (no secrets)      | `getPublicConfig`: `{ arbiterPubkey, feeAddressAction, network, timing }`                         |
| Merchants (list)    | `GET /api/admin/merchants`                   | admin session          | `listAdminMerchants` (`query-admin-merchants.ts`); hook `useAdminMerchants`                       |
| Suspend / restore   | `POST /api/admin/merchants/[pubkey]/suspend` | signed, signer `admin` | `setMerchantSuspended` (`mutations-admin-merchants.ts`); hook `useSuspendMerchant` (`postSigned`) |

`GET /api/public/config` is what a buyer's browser reads to verify a payment's fee script:
`arbiterPubkey` is `ADMIN_PUBKEY` (null when unset), `feeAddressAction` the full signed record (null
when not configured), `timing` the gateway-wide contract timing in seconds (`{ disputeWindowSec,
arbitrationSec, renewalWindowSec }`, `gatewayTiming()` from `DISPUTE_WINDOW_DAYS`,
`ARBITRATION_DAYS`, `RENEW_WINDOW_HOURS`). It is a GET, so `src/proxy.ts` (which only gates mutating
methods) needs no allowlist entry.

Hooks: `src/hooks/admin.ts` (`useAdminSettings`, `useSaveAdminSettings`, `useFeeForm`).
