# Domain `(merchant)` — Merchant dashboard

The merchant area behind a session (`src/proxy.ts` redirects to `/login` otherwise): the payments
(first-run setup, summary, list, detail, refund, and the co-signed release of legacy payments), the settings (payout address, display name,
webhook), webhooks and API keys.

## Pages

`src/app/(merchant)/layout.tsx` wraps every page in `MerchantShell` (`src/components/merchant-shell.tsx`), the merchant navigation on the shared `AppShell` (`src/components/app-shell.tsx`: the design system's collapsible sidebar from `lg`, a top bar with the same navigation in a left sheet below it, a user menu with copy public key, theme and sign out, and a `max-w-6xl` page column). Every page starts with `PageHeader` (`src/components/page-header.tsx`). UI primitives come only from `@tkstudio/design-system` (`.claude/skills/design-system`). Navigation: Payments (`/dashboard`, also active on `/payments/*`), Wallet, Developers
(Webhooks, API keys, Docs → `/docs` in a new tab) and Settings; the user menu has sign out. Sections may have no heading (the first and last); the sidebar reads the pathname, so it sits behind `Suspense` (on
`/payments/[id]` the pathname is only known at request time).

| Route            | Page                     | Component                                                                                                                                          |
| ---------------- | ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/dashboard`     | `dashboard/page.tsx`     | `PaymentsHome`: `MerchantSetup` until the settings exist, then summary + **New payment** + `PaymentsTable` (`?page`, `?status`, `?search`)         |
| `/payments/[id]` | `payments/[id]/page.tsx` | `PaymentDetail` behind `Suspense` (`use(params)`): status hero, details, refund, customer's receipt, technical details                             |
| `/settings`      | `settings/page.tsx`      | `MerchantSettingsForm`: the business and the defaults of new payments behind one **Save** (see below)                                              |
| `/webhooks`      | `webhooks/page.tsx`      | `WebhookSettingsCard`: one "Endpoint" card (URL, signing secret: reveal, rotate); `WebhookDeliveriesTable`: events and delivery attempts (`?page`) |
| `/api-keys`      | `api-keys/page.tsx`      | `ApiKeysTable` + `CreateApiKeyDialog` (key, copy-paste curl, close guard), revoke via `AlertDialog`                                                |

## Entities

`Merchant` (`merchant` table): `pubkey` (PK, FK `Account`), `displayName`, `payoutAddress` (Arkade
address), `webhookUrl?`, `webhookSecretEnc?`, `settingsActionId` (FK `SignedAction`),
`webhookActionId?` (FK `SignedAction`), `defaultLinkTtlMinutes?` + `defaultLinkTtlActionId?` (default lifetime of new payment links, minutes, null = the gateway's `CHECKOUT_TTL_MINUTES`), `defaultSuccessUrl?` + `defaultCancelUrl?` (default return URLs of new payments, null = none); `defaultCurrency?` (the currency new payments are priced in, `USD` or `EUR`, null = sats); these defaults are set together by their own signed `PUT /api/merchant/checkout-settings`, never part of the settings body the checkout verifies), `suspendedAt?`. The evidence of those defaults is `defaultLinkTtlActionId`, the `SignedAction` of the last `PUT /api/merchant/checkout-settings`; a body without `defaultCurrency` keeps the stored currency, whose evidence is then an earlier action (the last one that named it). The row is created by the first settings
`PUT` (upsert); a merchant with no row sees an empty form and a hint that a payout address is
required before accepting payments. The dashboard's setup wizard does that first save
(`MerchantSetup`, see Payments dashboard).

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
- `SettingsIntegrityBanner` is silent for `none` / `ok`. For every other state it shows one plain headline (locked, signed in to another account, "changed outside your account", "couldn't confirm these details are yours"), an optional action (`Save to confirm` re-signs the signed values) and the technical reason plus the untrusted claimed values folded under "Details". Used on the Settings, Webhooks and admin Settings pages. The unlock flow is the `UnlockDialog` of every merchant and admin page (not dismissable, opens by itself when the session is authenticated and the key is locked), so the banner has no unlock button of its own.
- `UnlockDialog` compares the pubkey derived from the unlocked key with the session pubkey; when
  they differ it shows an "Identity mismatch" dialog (unlock the right account, or sign out) instead
  of proceeding.

**The mobile app.** The app has no session cookie: it signs with the account key and the header
`x-request-pubkey` (signer `merchant`, [auth/flows.md](auth/flows.md)). Its first
`PUT /api/merchant/settings` creates the merchant for an account it registered first
(`POST /api/auth/register`): the route sets `createsMerchant`, which accepts a header key with no
`Merchant` row only when it is a registered `Account`. The arbiter key (`ADMIN_PUBKEY`, in either
parity) is refused, here and on every merchant route (403 "The arbiter account cannot be a merchant"), and every other merchant route answers 403 "Not a
merchant: save your business name and payout address first" until then. The app reads through signed
POSTs (this repo has no signed GETs): `POST /api/merchant/payments/read` (body `{ page?, status?,
search? }`) and `POST /api/merchant/payments/[id]/read` (empty body), the same answers as the
session GETs, `Cache-Control: no-store`, 120/min; they keep only a short-lived nonce, no `SignedAction`
(`evidence: false`).

**Known limit (rollback):** the browser cannot detect the server serving an **older**, validly
signed settings or webhook record. This is a residual known limit, left for Phase 3 or later.

The checkout applies the same rule to the payout address: it verifies the payout action against the
contract's merchant key in the buyer's browser and never sees a settings body that also carries the
webhook URL (see [checkout.md](checkout.md)).

## Webhook secret

`whsec_` + 32 random bytes (base64url), created by the first webhook `PUT` that sets a URL, stored
only encrypted (`webhookSecretEnc`, AES-256-GCM with `AT_REST_KEY`, bound to the merchant's row so a
copy in another row does not open, [data.md](data.md#secrets)).
A webhook `PUT` with `null` keeps the secret (no surprise rotation). It is revealed only by
the signed `POST /api/merchant/webhook-secret/reveal` (signer `session`: the session's own key must sign,
so a stolen or forged session cookie does not read it; `no-store`, 10 a minute, the body is not stored) and
replaced by a signed `POST /api/merchant/webhook-secret` (rotate, refused with 409 when no URL is set).
Events go to the URL of the **signed** webhook action, not to the column
([merchant/webhooks.md](merchant/webhooks.md#where-an-event-is-sent)).

## Settings page

One form and one **Save changes** (`MerchantSettingsForm`), in two cards as wide as the page with one row per setting (`common/setting-row.tsx`, shared with the Webhooks page).

**Business**

- **Business name** (shown to customers on the payment page).
- **Where payments go**, a choice: _Into your Antigone wallet (Recommended)_, the default, which always means the Arkade address derived in the browser from the unlocked key (`useOwnArkadeAddress`); or _Another Arkade address_, which reveals a mono input. A merchant whose verified stored payout differs from the wallet address opens on the second choice.

**New payments** (what every dashboard payment uses; an API request can set its own)

- **Currency** (`CurrencyField`: Euro, US dollar or Bitcoin in sats; only with `NEXT_PUBLIC_FIAT_PRICING_ENABLED=true`): the currency of new payments, null = sats, which is also what a merchant who never chose has. Payments already made keep theirs.
- **Payment link lifetime** (`LinkLifetimeSelect`): _Standard (the gateway's default)_ or a preset.
- **After a payment** (`defaultSuccessUrl`) and **Cancelled payment** (`defaultCancelUrl`): where the pay page's "Return to {merchant}" button and "Back to {merchant}" link lead; empty means none. Absolute http(s) URLs (`returnUrlSchema`, `src/lib/payment-link.ts`). They are links the customer clicks, never automatic redirects. `createPayment` copies them into a payment whose request leaves the field out (`null` means none), so a later change does not touch existing payments. `POST /api/v1/payments` still requires both URLs. Like the lifetime, they are display settings the browser does not re-verify.

The name and address are one signed body (`PUT /api/merchant/settings`) and the defaults another (`PUT /api/merchant/checkout-settings`, 409 before the settings row exists: the lifetime and both URLs in every body; `defaultCurrency` may be left out, which keeps the stored one, as the mobile app and a web build with the flag off do. With the flag off a currency other than null is a 422, and the stored one is left as it is). `useSaveSettingsPage` signs only what changed, settings first, one after the other, updates the settings cache after each step and shows one toast. Save is disabled while nothing changed (a `mismatch` / `unverified` / first-run state always counts as changed, so confirming is possible). There is no first-run warning: a fresh account sees the prefilled form (username, wallet address) with Save as the obvious action, and after the first save a success line links "Create your first payment" → `/dashboard` (later saves link "Back to payments"). The setup wizard saves through the same hook.

## Webhooks page

`WebhookSettingsCard` is one "Endpoint" card, as wide as the deliveries below, with an On / Off badge and one row per setting (`SettingRow`: what it is on the left, the control and its button on the right, stacked below `lg`): the URL with **Save** (`PUT /api/merchant/webhook`, disabled while nothing changed), then the signing secret (`SecretRow`: masked, reveal + copy, **Rotate** behind an `AlertDialog`). Before the first save, where the secret does not exist yet, one line says that saving creates it and what it is for. A merchant without a settings row sees one line with a "Go to setup" link to `/dashboard` (no dead end). `WebhookDeliveriesTable` (event, payment, status, last response with the attempts and the next one under it, created) links each payment to `/payments/{id}`, and replaces the retry-schedule paragraph with one line ("Failed events are retried up to 6 times", linking `/docs/webhooks#delivery-and-retries`); status names are unchanged (Pending, Delivered, Failed, No endpoint); load errors have a retry button.

## Webhook events and deliveries

Every status change of a payment (`payment.paid`, `.disputed`, `.released`, `.refunded`,
`.resolved`, `.expired`) writes a `WebhookEvent` in the same transaction as the change (the
outbox), and so does the buyer storing a signed release on a legacy contract version
(`payment.release_signed`, status still `paid`: co-sign to collect now; the current version's buyer
releases alone and you are paid with no action, so no such event); the tick `POST`s it to the webhook URL signed with this secret
(`x-gateway-signature: t=…,v1=HMAC-SHA256`), retrying after at least 1 m, 5 m, 30 m, 2 h and 12 h
(at the next tick after each wait). Events carry the payment's contract (`params`, `nonce`,
`contractVersion`, `contractAddress`); `verifyPaymentEvent` requires the merchant's own key,
accepted payout scripts and pins (arbiter key, highest fee, timing), checks the contract against
them, and recomputes the `paymentRef` and the address, instead of trusting the gateway (which holds
the HMAC secret). Events of a merchant without a URL are stored as `no_endpoint`. Entities, payload,
retries, the verification helper and its code sample: [merchant/webhooks.md](merchant/webhooks.md).

## Resource to endpoint to backend

| Resource             | Hook (`src/hooks/merchant.ts`)                                                                                                                        | Endpoint                                                                    | Backend                                                                                                                                                                                                            |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Read settings        | `useMerchantSettings` (`useMerchantSettingsQuery`)                                                                                                    | `GET /api/merchant/settings` (session)                                      | `getMerchantSettings` (`query-merchant.ts`)                                                                                                                                                                        |
| Save settings        | `useSaveSettingsPage` (below); the mobile app's POS wallet picker                                                                                     | `PUT /api/merchant/settings` (signed, signer `merchant`)                    | `saveMerchantSettings` (`mutations-merchant.ts`)                                                                                                                                                                   |
| Save settings page   | `useSaveSettingsPage` (Settings and the setup wizard: two `requestSigned("PUT", …)` in sequence, settings, then checkout settings; only what changed) | `PUT /api/merchant/settings`, `PUT /api/merchant/checkout-settings`         | as the two rows above and below                                                                                                                                                                                    |
| Save webhook         | `useSaveMerchantWebhook` (`requestSigned("PUT", …)`)                                                                                                  | `PUT /api/merchant/webhook` (signed)                                        | `saveMerchantWebhook` (`mutations-merchant.ts`)                                                                                                                                                                    |
| New payment defaults | `useSaveSettingsPage` (below)                                                                                                                         | `PUT /api/merchant/checkout-settings` (signed; 409 before the settings)     | `saveCheckoutSettings` (`mutations-merchant.ts`); `GET /api/merchant/settings` also answers `defaultLinkTtlMinutes`, `defaultSuccessUrl`, `defaultCancelUrl`, `defaultCurrency` and `gatewayDefaultLinkTtlMinutes` |
| Reveal secret        | `useRevealWebhookSecret` (`postSigned`)                                                                                                               | `POST /api/merchant/webhook-secret/reveal` (signed, no body stored, 10/min) | `getWebhookSecret` (`query-merchant.ts`)                                                                                                                                                                           |
| Rotate secret        | `useRotateWebhookSecret` (`postSigned`)                                                                                                               | `POST /api/merchant/webhook-secret`                                         | `rotateWebhookSecret` (`mutations-merchant.ts`)                                                                                                                                                                    |
| Deliveries           | `useWebhookDeliveries({ page })`                                                                                                                      | `GET /api/merchant/webhook-deliveries?page=N` (session)                     | `listWebhookDeliveries` (`query-webhooks.ts`)                                                                                                                                                                      |
| Payments             | `useMerchantPayments` (`src/hooks/payments.ts`)                                                                                                       | `GET /api/merchant/payments?page&status&search`                             | `listMerchantPayments` (`query-payments.ts`)                                                                                                                                                                       |
| Payments (app)       | the mobile app (signed read, no hook)                                                                                                                 | `POST /api/merchant/payments/read` (signed, `merchant`)                     | `listMerchantPayments` (`query-payments.ts`)                                                                                                                                                                       |
| One payment (app)    | the mobile app (signed read, no hook)                                                                                                                 | `POST /api/merchant/payments/[id]/read` (signed, `merchant`)                | `getMerchantPaymentDetail` (`query-payments.ts`)                                                                                                                                                                   |
| Wallet payout labels | `useWalletActivity` (`src/hooks/wallet.ts`)                                                                                                           | `GET /api/merchant/wallet/payments?txids=a,b,c` (session; ≤ 100 ids)        | `lookupMerchantPaymentsByTxids` (`query-wallet.ts`); [wallet.md](wallet.md#activity)                                                                                                                               |
| New payment          | `useCreatePayment` (`requestSigned("POST", …)`)                                                                                                       | `POST /api/merchant/payments` (signed, `session`)                           | `createMerchantPayment` (`mutations-payments.ts`)                                                                                                                                                                  |
| Cancel link          | `useCancelPayment` (`postSigned`)                                                                                                                     | `POST /api/merchant/payments/[id]/cancel` (signed, `session`)               | `cancelPayment` (`mutations-payments.ts`)                                                                                                                                                                          |
| One payment          | `useMerchantPayment`, `useMerchantVerification`                                                                                                       | `GET /api/merchant/payments/[id]` (session)                                 | `getMerchantPaymentDetail` (`query-payments.ts`)                                                                                                                                                                   |
| Refund               | `useRefundCoin` (merchant key, in the browser)                                                                                                        | the operator (`submitTx`/`finalizeTx`), then `/sync`                        | `submitRefund` (`src/lib/contract/spend.ts`)                                                                                                                                                                       |
| Co-sign              | `useCosignRelease` (merchant key, in the browser)                                                                                                     | the operator, then `/sync`                                                  | `cosignRelease` (`spend.ts`)                                                                                                                                                                                       |
| Renew now            | `useRenewCoin` (no key, in the browser)                                                                                                               | the operator (intent), then `/sync`                                         | `submitUnsigned` (`spend.ts`)                                                                                                                                                                                      |
| Offer partial refund | `useOfferPartialRefund` (merchant key, in the browser)                                                                                                | `POST /api/merchant/payments/[id]/refund-offer` (signed, `merchant`)        | `storeRefundOffer` (`mutations-refund-offer.ts`), `presignPartialRefund` (`spend.ts`)                                                                                                                              |
| List keys            | `useApiKeysQuery` (`src/hooks/api-keys.ts`)                                                                                                           | `GET /api/merchant/api-keys` (session)                                      | `listApiKeys` (`query-api-keys.ts`)                                                                                                                                                                                |
| Create key           | `useCreateApiKey` (`postSigned`)                                                                                                                      | `POST /api/merchant/api-keys` (signed)                                      | `createApiKey` (`mutations-api-keys.ts`)                                                                                                                                                                           |
| Revoke key           | `useRevokeApiKey` (`postSigned`)                                                                                                                      | `POST /api/merchant/api-keys/[id]/revoke` (signed)                          | `revokeApiKey` (`mutations-api-keys.ts`)                                                                                                                                                                           |

## Payments dashboard

The server never signs and is never trusted about funds: the merchant's **browser** verifies each
payment's contract and builds, signs and submits every spend straight to the Arkade operator. The
server learns the outcome from the next sync (the page calls `POST /api/pay/<id>/sync` after each
action, and the watcher runs every 15 minutes).

**Setup** (`PaymentsHome` → `MerchantSetup`, `src/components/merchant-setup.tsx`). A merchant with no settings row
sees only the setup wizard: no list, no New payment button. It has three steps, and a fourth, _Your prices_, with `NEXT_PUBLIC_FIAT_PRICING_ENABLED=true` (`setupSteps`, `src/lib/merchant/setup.ts`). (1) _What is your business called?_, prefilled from the
username. (2) _Where should your money arrive?_, the same choice as Settings (`PayoutAddressField`: this browser's
wallet address from `useOwnArkadeAddress`, or another Arkade address);
Without prices in a currency **Finish setup** saves both answers here with one signed `PUT /api/merchant/settings`; with them the button is **Continue** and nothing is saved yet. It is
disabled while the key is locked and, with the wallet chosen, while its address is missing (it is derived from the
operator's info); a notice above it says which: the account to unlock, the address on its way (`WalletAddressNotice`),
or the address that could not be read, with **Try again** and the other choice as the way on. Then, with the flag on, _Which currency do you price in?_ (`CurrencyField`, nothing preselected, **Finish setup** disabled until a choice): it signs `PUT /api/merchant/settings` and then `PUT /api/merchant/checkout-settings` (the other defaults as stored, null on a new account), with one toast (`useSaveSettingsPage`). If only the second fails the wizard stays on this step, says that the business is saved and the currency is not, and trying again signs only the second (the settings are signed again only if the answers changed). A reload there opens the dashboard: the merchant prices in sats until it is changed in Settings. Last, _You're ready to get paid_: how a payment works, with the hold period from
`GET /api/public/config`, then **Create your first payment** (opens New payment) or **Go to payments**. Nothing is saved
before the last question is answered, so a reload before that starts again from step 1. The stepper and the step frame (`common/step-wizard.tsx`)
are shared with the account creation wizard.

**Summary** (once settings exist). Four tiles from the newest page of the payments list (the same query the table
uses, one request): needs your attention (an actionable flag, a customer who confirmed, a review; links to
`?status=attention`), waiting for customers (`created` + `awaiting_payment`), paid · on hold, paid out. With more
than one page of payments a caption says the numbers cover the latest 20. The primary action is **New payment**
in the page header.

<a id="line-items"></a>

**Line items.** A payment can carry what is sold, line by line (`items`: `{ name, unitPrice, quantity }`,
1..50 lines, `src/lib/payment-items.ts`, pure and shared with the browsers and the mobile app; column
`Payment.items`, JSON text). Their total must equal `amount`, or `price.value` in cents (422 otherwise),
and the description becomes
optional (default `summarizeItems`: "2× Coffee, Croissant"). Items are display data like the description: the
contract knows only the total. In the New payment dialog **A list of items** opens an
editor (`ItemsEditor`: name, quantity, unit price per line, the live total; at least one line); the detail shows an **Items** card (`PaymentItemsList`), with the lines of a pending offer
marked "offered back" and those of a settled refund "Refunded" / "X refunded".

**New payment** (`CreatePaymentDialog`, the counter flow): a wizard, one question at a time with **Back** on each step.
(1) _How do you want to set the price?_ **A fixed total** or **A list of items** (`ChoiceList`). (2) The amount, or the
items ([above](#line-items)). (3) _What is it for?_ For a fixed total the payment reason, required; for a list an
optional title (empty: the items' summary). Then "Create payment link". Amounts are sats, or the
merchant's currency (below). Nothing else is asked: the
merchant's defaults apply (Settings), and only the API sets a reference, a link lifetime or return URLs per payment.
The body leaves the link lifetime to the server but carries the default return URLs (null for none): the link's pin
commits to them, so this browser must know them to check the link it gets (`isRequestedLink`). The wizard therefore
waits for the settings. `POST /api/merchant/payments` (`signedRoute`, signer `session`, `merchantCreatePaymentSchema`: the API's
fields without metadata, `successUrl`/`cancelUrl` optional: left out is the merchant's default, `null` is none) runs `createMerchantPayment` (`mutations-payments.ts`):
403 for a suspended merchant (the API-key check does not run on a session) or one without settings, 422 with
`minimum` for an amount too small, 503 when the gateway is not configured, 429 past 30 creations a minute per
merchant (`DASHBOARD_PAYMENTS_PER_MINUTE`; for a session checked before the signed action is stored, for the
mobile app after its signature proved the key, so nobody can spend another merchant's budget) or at the cap of
open links ([limits](#creation-limits)). The dialog then shows the amount, the QR of `checkoutUrl` and Copy, and is
**live**: it polls the payment every 2.5 s while open, and defers the idle lock until the payment expires (at most
45 minutes, [auth/keys-vault.md](auth/keys-vault.md)). "Waiting for the customer…" becomes "Customer is paying…"
when the customer starts paying (`awaiting_payment`). When the gateway reports `paid` or `released` it says
"Reported paid, checking…" and flips to the "Paid" status hero with **View payment** and **New payment** only once
this browser confirmed it: the contract verified with the merchant's key (`useMerchantVerification`) and the whole
amount found at its scripts on the network (`useReceivedCheck` → `receivedState`: there now with at least 12 h to its
expiry, or paid out by a `release` or `claim` it read). The gateway chooses everything it answers, the payment's id
included, so `checkSale` (`src/lib/paid-check.ts`) holds it against what this browser knows: the amount the merchant
**typed** (also shown: never the gateway's), the link (`isRequestedLink`: its [pin](checkout.md#the-payment-link) is the one
of the typed order for the key unlocked here, or the QR is never shown), the created id (a 404 or 409 for it later,
`isGone`, is said as a problem, not as waiting), the time of the click (money that reached the network more
than 5 minutes before it is another sale's) and the contracts already counted for other sales while the page is open. A
different amount is reported even before the customer pays. Once shown, "Paid" stays, also when the account locks. If it
cannot be confirmed (locked account, failed check, network, a clock more than 5 minutes ahead) it says why and not to hand over the goods; a cancelled or expired link shows that instead. The footer while waiting is a quiet **Cancel link**
and **Done**. One muted line under the QR says not to open the link on this device (paying from it would make this
browser the payer).

**In the merchant's currency** (with `NEXT_PUBLIC_FIAT_PRICING_ENABLED=true` and a stored `defaultCurrency`,
`pricingCurrency`; otherwise the dialog, its body and its checks are the sats ones). The inputs show the currency
(`inputMode="decimal"`, a comma or a dot, `parseMoney`; no float), a total from 1.00 to 100,000.00, and "About N sats"
under each total when this browser has a verified rate (`useCurrentRate`; it decides nothing, and a payment is created
without one). The body asks `price: { currency, value }` in cents, items' `unitPrice` in cents too. The form keeps the
currency it was started with: a change in another tab applies from the next payment, and the sale remembers what was
submitted (`Sale.ask`). The live dialog shows the typed price, and "Paid" also shows the sats under it. `checkSale`
then asks, instead of the typed sats: the created `price` is the typed one (`amount` is null until the buyer
registers), the link's v2 pin, the verified contract, a `rateCheck` of `ok` for that price and those sats
([checkout.md](checkout.md)) with `fixedAt` no earlier than the sale (the same 5 minutes of tolerance), then the money
on the network. A rate that does not verify, or is older than the sale, is reported even before payment: "The exchange
rate of this payment could not be verified. Don't hand over the goods."; a rate not checked yet is never "Paid".

**Cancel link** (the payment detail's hero and the dialog, behind an `AlertDialog`): `POST
/api/merchant/payments/[id]/cancel` (signed, `session`, empty body) → `cancelPayment`: `created → expired`
by compare-and-set (`transition`, so `payment.expired` is written like the tick's). 404 for another
merchant's payment, 409 once the buyer clicked "Pay {amount}" (a coin may be on its way; it expires by itself).
A link is single-use: a customer who started paying and let the pay window lapse needs a new payment.
The API has no "cancelled" status: the UI shows **Cancelled** (`wasCancelled`) for an `expired` payment with no
contract whose checkout window had not passed, and "Expired" otherwise.

**List** (`PaymentsTable`, fe-patterns): one `useQueryStates` for `page`, `status` and `search` (debounced 350 ms,
any part of the id or the **whole** reference, case-insensitive: references and descriptions are
encrypted in the database, [data.md](data.md#encryption-at-rest)); 20 per page, newest first. The filter is "All payments",
**Needs attention** (first), then one entry per status in the merchant's words. "Needs attention" is not a status
the API knows, so it filters the rows of the page on screen (`rowNeedsAttention`) and says so; the other filters are
server-side. The whole row is clickable (and its description is a real link for the keyboard). Each row:
description and reference, status badge (merchant labels, below), "Customer confirmed" when the buyer stored a release
that parses (`parseBuyerRelease`; legacy contract versions only), the flags the merchant can act on (each row carries
`extraCoins`, null when what is stored cannot be read), amount (with
"received X" under it only when `paidAmount` differs) and created. A priced payment's amount is its `price` with
the sats under it once it has them (`priceFirst`, `src/lib/amount-unit.ts`); the list has no verified contract, so
it shows the price as the gateway reports it and converts nothing. The list refreshes every 10 s while any row
is `created` or `awaiting_payment`. A hand-edited `?page` is clamped to 1..10,000 before the request; a page past the
last one shows "No payments on page N" with **Go to page 1**. `GET /api/merchant/payments`
(`merchantPaymentsQuerySchema`) answers `{ data, total, pageSize }`; 422 for a bad query.

**Status words** (`PaymentStatusBadge`, `audience` = `merchant` | `buyer` | `admin`; the API values never change).
Merchant: `created` Link not opened, `awaiting_payment` Customer is paying, `paid` Paid · on hold, `released` Paid
out, `refunded` Refunded (Partially refunded when `refundedAmount < paidAmount`), `disputed` Under review, `resolved`
Review closed, `expired` Expired (Cancelled in the detail when the merchant cancelled it). Buyer: Not paid yet,
Paid · protected, Completed, Refunded, Under review, Review closed, Expired. Admin keeps the plain names.

**Detail** (`GET /api/merchant/payments/[id]`, 404 for another merchant's): the API's `PaymentDto`
plus what verification needs: `description`, `nonce`, `feeBps`, `buyerPubkey`,
`buyerRefundAddress`, `contractParams`, `claimAt`, `arbitrateBy`, `coinOutpoint`,
`vtxoExpiresAt`, the frozen fee action (`feeAddressAction`), **every** signed settings change of
the merchant (`payoutActions`, newest first, at most 50: the contract may pay a payout address the
merchant has changed since), the payment's `contractVersion` (a label for the browser's bundled registry:
verification, refund, claim and renewal use that version's artifacts, [contract.md](contract.md#contract-versions))
and the buyer's stored release (legacy, `buyerRelease`, see
[checkout.md](checkout.md)).

**Verification** (`useMerchantVerification` → `verifyMerchantPayment`, `src/lib/contract/verify.ts`;
a priced payment's rate is checked beside it as `rateCheck`, which pauses nothing,
[contract.md](contract.md#rate-check)):
the same checks as the buyer's checkout ([contract.md](contract.md#how-the-buyers-browser-verifies-a-contract))
except two: `merchantScript` must be the payout address of one of `payoutActions` **signed by the key
held in this browser** (`useMerchantKey()`, never the session pubkey; a session for another key is
"Identity mismatch"), and `claimAt` must equal the one shown. `amount`, `buyerPk` and the buyer's
refund address are compared with the values shown, so what the page shows is the contract's; the
arbiter and fee address are checked against this browser's arbiter pin (`useGatewayConfig`), the
operator's numbers are fetched from the operator. When all is well verification is only a quiet "Verified" pill in the
header (`PaymentVerificationPill`; "Verified" only on `ok`). The full alert (`PaymentVerificationBadge`) appears only
when something is wrong or the merchant must act: locked account, identity mismatch, could not be checked, or the
payment did not pass the check (one plain headline; the list of mismatches is collapsed under "What did not match").
Once verified the page shows the contract's terms from the verified parameters, not from the row. **Refund, the
customer-confirmed payout and the technical Renew are disabled unless verified**; the alert says why.

**A priced payment in the detail.** The total reads as the price with the sats under it (the price alone before
registration); the other figures (service fee, you receive, customer paid, refunded) are exact sats. Only with
`rateCheck` `ok` do they carry their value at the payment's rate (`valueText`), and Technical details gain
"Exchange rate" and "Rate fixed". A `bad` rate shows sats only, with `ExchangeRateWarning`, and pauses no action.
While the contract is not verified the price is shown as reported, with no value and no rate. The line items are in
the currency whatever the rate (they are the order). Their refund marks, and "Part of it" in the currency, need a
`rateCheck` `ok` ([partial refund](#partial-refund-priced)); without it the dialog takes a plain amount in sats,
never item by item, and no line is marked.

<a id="late-worth"></a>

**What a late payment was worth.** On a priced payment flagged `late`, the flag reads "Paid late: worth €48.70 when
it was detected", with the date of the rate. The detail carries `lateRate`, the signed quotes the tick stored
([lifecycle.md](lifecycle.md#statuses-and-transitions)), and `latePaymentWorth` (`src/lib/merchant/late-worth.ts`)
shows it only with the contract and the payment's rate verified, quotes that verify for the currency, and a date from
the money's arrival (5 minutes of clock) to 24 hours after it; while the network has not told the arrival, nothing is
shown. It values the coin's sats as the network
shows them, else `paidAmount`. The gateway chooses when the rate was read, so the date is part of the line. The list,
the public API and webhooks carry only the flag.

**Detail layout** (`PaymentDetail`, organised by task). A status hero (`PaymentHero` on `common/status-hero.tsx`: tone,
icon, title, one line on what happens next, the amount) answers "did I get paid, how much do I receive (amount minus the
service fee), when does it arrive, what do I do now": `created` shows the QR and copy link to re-show to the customer
plus **Cancel link**; `paid` shows "Paid" and the date it reaches the wallet (`claimAt`), or "Customer confirmed" with
**Get paid now** (`CosignReleaseCard`) when a release is stored; `released` shows "Paid out" with **View in wallet**
(`/wallet?tx=<last txid>`, the wallet highlights the row); `refunded` says how much went back (Partially refunded
when less than was paid); `disputed` says "Under review" with the chat right underneath. Under the hero: the
verification alert if needed, the flags the merchant can act on (`PaymentFlags only="actionable"`: underpaid, paid
twice, paid late, arrived with a token or close to expiry, renewal overdue, recovery needed, automatic step failing (until the payment settles); `flagText` in
`src/lib/payment-flag-text.ts`, which depends on where the payment stands: a flag that speaks of another
coin never tells the merchant of a `paid` payment not to ship, and once a payment settles only what an extra
coin still needs stays actionable, [lifecycle.md](lifecycle.md#flags)), the pending refund offer,
an **Extra payment** row with its own refund for each extra coin (`extraPayments`, `src/lib/merchant/extra-payments.ts`), the dispute chat and one **Summary** (the line items,
amount, service fee and, while it is certain, what you receive). On their left (`lg` and up; under them on smaller
screens) one card: **Customer's receipt** on top once the customer started paying (QR + copy link of the buyer's page;
not a click-through, the merchant's own browser must not open it), then **Progress** (`PaymentTimeline`: the payment's
steps with their dates, the current one marked). **Refund…** is the page header's action, shown while the coin is live. Last, a collapsed **Technical details** (`PaymentTechnicalDetails`: the payment's coin and extra coins
with outpoints, **Claim now** and **Renew now**, the contract's deadlines and address, the customer's refund address,
transactions with explorer links, and the flags nobody can act on). Claim now is disabled with its date until the
review period ends; Renew now is disabled with the date its window opens. Both show an inline "done" line after a
success. Every action ends on a persistent trace: the hero and the progress update after the post-action sync, and the
refund dialog ends on its own "Refund sent" / "Refund offered" screen.

**Refund the customer** (`RefundDialog`): one "Refund…" button in the page header for the payment's coin (and "Refund extra" on each extra coin)
opens one dialog. Everything: the whole coin to the customer's refund address, no fee, then a "Refund sent" screen.
Part of it (status `paid` or `disputed` and `partialRefundSupported`): see Partial refund below. Every action first
looks up the coin at the verified open and disputed scripts on the operator's indexer (`readPaymentCoins`,
`pickPaymentCoin`, `src/lib/contract/coins.ts`; the gateway's outpoint only chooses among several, [contract.md](contract.md#timing-bounds)):
none there, or several and no valid hint → refused with a message, nothing signed. A refund is also refused when the
coin's value is not the one the dialog showed, which is always the network's (the button waits for it), and "Refund
extra" unless the network shows another funded coin that is the payment: still there, or released, claimed, refunded or
decided (`pickExtraCoin`). A lone coin is the payment itself, whatever status the gateway reports. The page itself uses the
coin found on the network once read, and warns ("We can't find this payment's funds on the network") when the gateway
says paid or disputed and there is none.

| Action                                 | Who signs                     | How (`src/lib/contract/spend.ts`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| -------------------------------------- | ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Refund                                 | merchant key (`RefundDialog`) | `buildSpend("refund")` from the verified params and the fresh coin, `submitRefund` (`.send()` on a client with the merchant's identity): the whole coin to the buyer's refund script, no fee. Also how the merchant concedes a `disputed` payment: the coin is then at the `PaymentDisputed` script (read from the operator) and the refund ends the dispute without the arbiter                                                                                                                                                                                                                                     |
| Co-sign release (legacy versions only) | merchant key                  | `CosignReleaseCard` (the hero's **Get paid now**) when the buyer stored a release (a payment whose contract version has `release` = merchant + buyer + operator, [contract.md](contract.md#contract-versions)) and the payment is `paid`; refused for a buyer-only version, where the buyer's `release` pays you with no action: `cosignRelease` rebuilds the release, requires the buyer's PSBTs to be that build (same txids) and signed by `buyerPk`, signs its own build, submits and finalizes (one round); a release signed over a coin since renewed is "the buyer must sign again" (`ReleaseStaleCoinError`) |
| Claim now                              | nobody (`ClaimNowButton`)     | in Technical details, enabled once the verified `claimAt` has passed (by this browser's clock), not shown for a disputed payment; `useClaimCoin` re-reads the coin (must be at the open script) and `submitUnsigned(buildSpend("claim"))`: the same keyless claim the tick submits, so collecting never depends on the scheduled jobs                                                                                                                                                                                                                                                                                |
| Renew now                              | nobody (`RenewNowButton`)     | in Technical details, disabled with its date before the window (`vtxoExpiresAt − renewalWindow`); refused before `expiresAt − renewalWindow` of the fresh coin; `submitUnsigned(buildSpend("renew"))`, one intent for this coin, waits for the next batch; a fee the operator charges is shown (`RenewFeeError`: nothing spent)                                                                                                                                                                                                                                                                                      |

The browser never signs a PSBT the server (or the buyer) assembled: it signs its own build only.

**Dispute chat.** While the payment is `disputed` or the buyer's dispute reason was recorded
(`disputeOpened` in the detail), the page mounts `DisputeChatThread` once the contract is verified:
the E2E chat with the buyer and the arbiter, read and written with the key unlocked in this browser
(`useMerchantKey`), the buyer key coming from the verified params ([crypto/chat.md](crypto/chat.md)).
The payment detail also answers `disputeOpened`.

## Partial refund

When the merchant and the customer agree out of band that part of the payment goes back, the merchant
chooses how much; the rest goes to the merchant, and the gateway fee is paid as usual. **The merchant
cannot do this alone**: the `partialRefund` leaf needs the buyer's signature too (a merchant-only split
would let a merchant "refund" 331 sats and take the rest before `claimAt`, killing the buyer's right to
dispute). So it is one round with the roles of the release swapped
([contract.md](contract.md#spend-builders)): the merchant signs first, the buyer accepts on the pay page
([checkout.md](checkout.md#after-payment)).

**Offer** (`PartialRefundFlow`, the "Part of it" choice of the Refund dialog on the payment's own coin, `useOfferPartialRefund`).
Shown only while the status is `paid` or `disputed` and `partialRefundSupported` (the payment's stored leaves
have the function, `supportsPartialRefund`); **disabled unless the contract is verified**, like Refund. The
form (react-hook-form + zod, `usePartialRefundForm`) takes the sats the buyer gets back and previews the merchant,
buyer and fee legs live (`partialRefundSplit` = `computeVerdictSplit` with the buyer amount above 0; the contract's
dust and `amount − fee` rules show as field errors). "Review offer" switches the same dialog to a confirm state listing
the exact outputs (with Back); "Offer refund" re-reads the coin from the operator (`pickPaymentCoin`, open or disputed), rebuilds the spend from the
VERIFIED parameters, **refuses if its outputs differ from the reviewed ones** (`sameOutputs`), signs input 0 of the
Arkade transaction and every checkpoint with the unlocked merchant key (`presignPartialRefund`) and posts
`{ merchantShare, psbt, checkpoints }`. On a disputed coin the same offer settles the dispute without the arbiter
(the buyer's contract leaf is `PaymentDisputed.partialRefund`).

<a id="partial-refund-priced"></a>
**A priced payment.** With a verified rate the form, the plain amount and each line, is typed in the payment's
currency (a comma or a dot, never floats, `parseMoney`): `sats = satsForPart(cents, { price, amount })`, at the
payment's rate, with `amount` from the verified contract (`typedRefundSats`, `src/lib/partial-refund.ts`). That is
only a way to type it: the split is in sats, of the coin as the network shows it, through the same
`computeVerdictSplit`, whose refusals show under the field. Every cent of the price is refused there and points to
**Everything**. The review lists the exact sats of each output with their value and says "At the rate of the payment.
These sats may be worth more or less today." With a bad rate the form is in sats, without items. **Everything** is
always there.

**Per item.** For a payment with line items the "Part of it" choice reads **Some items**: next to each line
the merchant types the sats of it to give back (**All** = the whole line, a smaller number = part of it, empty
= none; `ItemPicker`). The refund is their sum and goes through the same split, review and signing; the choice
is posted with the offer as `items: [{ index, amount }]`, or on a priced payment `[{ index, value }]` with `value`
in cents (`itemRefundsSchema`: one kind per list). "Enter a plain amount instead"
falls back to the single field (no breakdown). Every line selected in full exceeds `value − fee`, so the form
points to **Everything** (the whole coin back, no fee, no buyer signature). The breakdown is a note, never
trusted for funds: the server only checks that it fits the payment's items and unit (`validItemRefunds`: `value` on a priced payment,
`amount` on any other; 422 otherwise),
and every screen shows it only when it sums to exactly the buyer's leg (`refundBreakdown`; on a priced payment
`satsForPart` of the summed cents, so only with a verified rate). When the refund
settles the watcher records it as `refundedItems` ([lifecycle.md](lifecycle.md#statuses-and-transitions)).

**Endpoint.** `POST /api/merchant/payments/[id]/refund-offer` (`signedRoute`, signer `session`, `refundOfferSchema`,
48 KiB cap, `storeBody: false`: the PSBTs live once, in `Payment.merchantRefundOffer`). `storeRefundOffer` is a
compare-and-set on `status in (paid, disputed)` and ownership; a new offer replaces the previous one. 404 for an
unknown payment or another merchant's, 409 for no buyer yet, a contract without the leaf, or another status, 413 / 422
as for the release. The server validates nothing about the PSBTs: it cannot move funds with them, and the buyer's
browser accepts only exactly its own build. The offer is dropped by the watcher when the coin is renewed or
disputed, and on settlement. **A signed offer cannot be withdrawn**: until the coin moves (a renewal, a release, a
dispute, a refund) the buyer may still submit it, so the dialog says so.

**Display.** The detail (`GET /api/merchant/payments/[id]`) answers `refundOffer: { merchantShare } | null`,
`partialRefundSupported`; a payment page with an offer shows "Refund offer sent", and once refunded shows what
the buyer received (`refundedAmount`). The list and the public API answer `refundedAmount` (sats the buyer got back,
null unless refunded; a value below `paidAmount` is a partial refund) and the `payment.refunded` webhook carries
`refundAmount` ([merchant/webhooks.md](merchant/webhooks.md)). The status after the buyer completes it is
`refunded` ([lifecycle.md](lifecycle.md#statuses-and-transitions)).

## API keys

`ApiKey` (`api_key` table): `id`, `merchantPubkey` (FK `Account`), `prefix` (unique), `hash`, `name`,
`createdAt`, `lastUsedAt?`, `revokedAt?`. The secret is `sk_` + 32 random bytes (base64url), `prefix`
is its first 12 characters (the lookup handle) and `hash` a sha256 that commits to the merchant's key and the secret, stored encrypted and bound to the row, so a row
written or repointed in the database is no key ([data.md](data.md#encryption-at-rest)). **Only the hash is stored**, and revoking overwrites it;
the secret is returned once by the create `POST` and shown once in the dialog: the key with a copy button (turns to "Copied"), a ready-to-paste `curl` that creates a test payment with it on `POST /api/v1/payments` (same shape as the quickstart; copying it also counts as having copied the key) and a link to `/docs/quickstart`. Closing the dialog (Done, Esc, overlay, X) before the key was copied asks "Close without copying the key?" (`Copy key` keeps the dialog open); the secret is dropped on close. The empty state's only action is Create key. The signed create body is just `{ name }` (1..64), so the stored
`SignedAction` evidence never holds a secret. Only an account session is needed to create a key
(settings may come later; Phase 2 enforces them at payment creation). At most 10 active keys per
merchant (409 beyond that). Revoke is idempotent (the first `revokedAt` is kept) and answers 404 for
an unknown id or another merchant's key. The list never returns `hash`.

**Auth rule for `/api/v1`** (`authenticateApiKey(authorization)` in `src/lib/api-keys.ts`): parse
`Authorization: Bearer sk_…`, look up by prefix, compare the sha256 with `timingSafeEqual`. It returns
`null` for a missing/malformed header, unknown prefix, wrong secret or revoked key (route answers
401); `{ merchantPubkey, suspended: true }` for a key of a suspended merchant (route answers 403, and
`lastUsedAt` is not touched); otherwise `{ merchantPubkey, suspended: false }` and `lastUsedAt` is
updated. Before the lookup, `requireApiKey` counts the call against 600 a minute per client IP
(429, [ddos.md](ddos.md)). The key list answers at most 100 keys, the active ones first.

## Arkade addresses

`src/lib/ark/address.ts`: `isArkadeAddress(value, network)` decodes with the SDK's `ArkAddress.decode`
and checks the address version (0) and the prefix of the network (`tark` for mutinynet, `ark` for
mainnet); `addressToScript`
returns the hex `pkScript` (used by the payment contract). Onchain addresses are rejected.
`isOnOperator(address, signerPubkey, network)` also requires the address's server key to be the
operator's signer key: the checkout requires it of the payout, fee and refund addresses.

`arkadeAddressForPubkey(pubkey, info)` derives the Arkade address a key controls: the SDK's default
VTXO script (`DefaultVtxo.Script`) with the operator's signer key and unilateral exit delay from
`fetchOperatorInfo()` (`GET` on `config.operatorUrl`). Pure apart from that fetch.

**Payout prefill** (the payout address is the wallet of the same key, [wallet.md](wallet.md)): when a key is unlocked and the merchant has no settings row yet,
`useOwnArkadeAddress` (`src/hooks/merchant.ts`) derives the address of that key and
`MerchantSettingsForm` selects "Into your Antigone wallet" with it and prefills the username into the empty business name. The wallet choice always follows this derived address; the merchant can switch to "Another Arkade address", and nothing is saved until they press Save. It is derived in the browser from the
unlocked key, so the server cannot change it. Once a settings row exists, the verified stored value
is used instead and the suggestion is not applied.

## Environment

`AT_REST_KEY` (32 random bytes, base64) encrypts secrets at rest; `AT_REST_KEY_PREVIOUS` and
`AT_REST_ALLOW_V1` serve its rotation ([data.md](data.md#rotating-at_rest_key)), `AT_REST_ALLOW_PLAINTEXT` the
[encryption of an existing database](data.md#encrypting-an-existing-database). It protects webhook secrets and
business data, and seals each payment's terms; the server holds no key that can move funds.

## Public API: create and read payments

Server-to-server, authenticated with `Authorization: Bearer sk_…` (`requireApiKey` in
`src/lib/api-route.ts`, on top of `authenticateApiKey`). Routes: `src/app/api/v1/payments/route.ts`
(POST) and `src/app/api/v1/payments/[id]/route.ts` (GET); backend `createPayment`
(`mutations-payments.ts`), `getPaymentForMerchant` / `toPaymentDto` (`query-payments.ts`); schema
`createPaymentSchema` (`src/validators/payments.ts`).

**`POST /api/v1/payments`**, body: `amount` (integer satoshi, 1..2,000,000,000) **or** `price`
([below](#priced-payments)), exactly one, `reference?`
(≤ 128), `description` (1..500; optional when `items` are sent), `items?` (1..50 line items whose total
must equal `amount`, [above](#line-items)), `metadata?` (string to string, ≤ 20 keys), `successUrl`,
`cancelUrl` (absolute http(s) URLs), `linkTtlMinutes?` (10..43,200: how long the link can be
opened; default the merchant's, else `CHECKOUT_TTL_MINUTES`). Optional header `Idempotency-Key` (1..255). Response (the
same shape `GET` returns):

```json
{
  "id": "pay_…",
  "reference": "order-42",
  "status": "created",
  "merchantPubkey": "02…",
  "checkoutUrl": "${APP_URL}/pay/pay_…#c=<pin>.<token>",
  "amount": 100000,
  "fee": 2500,
  "price": null,
  "rate": null,
  "expiresAt": "ISO-8601",
  "contractAddress": null,
  "paidAt": null,
  "paidAmount": null,
  "flags": [],
  "extraCoins": [],
  "items": [],
  "refundedItems": [],
  "refundedAmount": null,
  "settledAt": null,
  "txids": []
}
```

The row is created with status `created`; **no contract exists yet** (the buyer's key and refund
address are needed: the checkout registers them, see [checkout.md](checkout.md)), so
`contractAddress` is `null` and `contractParams` is empty. At
creation the gateway freezes `feeBps` and the signed fee settings action itself (`feeActionId`:
the contract later gets its fee address, and the checkout verifies that record), computes `fee =
computeFee(amount, feeBps, dust)` with the operator's dust, sets `expiresAt = now + link lifetime`
(`linkTtlMinutes`, else the merchant's default, else `CHECKOUT_TTL_MINUTES`; the buyer's "Pay {amount}" click moves
it to the pay window, [lifecycle.md](lifecycle.md)), draws a 32-byte `nonce` and stores both contract artifacts (PaymentOpen and
PaymentDisputed) as the compiler's file text, which pins the contract version of this payment.
`metadata` and `txids` are stored as JSON text. `APP_URL` is the base of `checkoutUrl` (`appUrl()`,
`src/lib/config.ts`): required in production, where an unset value makes creation answer 503 rather
than hand out localhost links; elsewhere it defaults to `http://localhost:3000`.

After creation the status moves as [lifecycle.md](lifecycle.md) describes (the watcher and the
tick). `paidAmount` is the value, in sats, of the payment's coin (the first coin at the contract
address that the contract counts as funded). The payment is `paid` only when it carries the whole
`amount` (above it for an overpayment, whose surplus above 330 sats the contract returns to the
buyer on settlement) and is a coin the merchant can count on: no Arkade asset (flag
`carries_asset`), not put on-chain (flag `unrolled`) and at least 12 h from its batch expiry (flag `coin_at_risk`), see
[lifecycle.md](lifecycle.md#sound-coins). A coin short of `amount` by at most `4 × maxRenewFee` (≤ 0.8 %) leaves the
payment unpaid with the flag `underpaid`: the merchant may refund it, and after the dispute window
anyone may claim it (it then settles, paying the merchant less). `flags` lists the watcher's flags
(`underpaid`, `carries_asset`, `coin_at_risk`, `unrolled`, `late`, `extra_coin`, `bounced`, `swept`, `unclassified`, `no_watch_data`,
`ambiguous_renewal`, `renew_fee`, `renew_overdue`, `unspendable`, `spend_failing`, `unreadable`; see
[lifecycle.md](lifecycle.md#flags)). `refundedAmount` is the sats the buyer received when the payment was refunded (the whole coin for a
refund, the buyer's leg for a partial refund; null otherwise). `items` are the line items sent at creation and
`refundedItems` which of them a refund gave back (`[{ index, amount }]`, or `[{ index, value }]` in cents on a priced
payment; both empty arrays when none). `extraCoins` lists other funded coins at the same address
(`[{ outpoint, value }]`, e.g. a buyer who paid twice), which the merchant may refund before the
dispute window ends; otherwise they are claimed for the merchant after it. `paidAt` is when a paid
payment's coin was created, `settledAt` when the watcher saw the payment settle, and `txids` lists
the funding coin's txid then each Arkade transaction that spent the payment's coin.

| Status | When                                                                                                                 |
| ------ | -------------------------------------------------------------------------------------------------------------------- |
| 201    | Payment created                                                                                                      |
| 200    | Idempotent replay: same key and same body, the existing payment is returned (no second row)                          |
| 400    | The body is not valid JSON                                                                                           |
| 401    | Missing, malformed, unknown or revoked API key (`WWW-Authenticate: Bearer`)                                          |
| 403    | The merchant is suspended, is the arbiter's account, or has no settings (no payout address) yet                      |
| 404    | `GET` only: unknown payment id, or one that belongs to another merchant                                              |
| 409    | The stored payment is not the one created: its merchant, amount or order was changed in the database (`GET`, replay) |
| 422    | Invalid fields (`issues`); bad `Idempotency-Key`; same key with a different body; amount too small (`minimum`)       |
| 429    | Past the merchant's calls per minute, or its open payment links ([limits](#creation-limits))                         |
| 503    | The gateway has no valid signed fee address yet, or (production) `APP_URL` is not set                                |

<a id="creation-limits"></a>

**Creation limits.** Per merchant, whatever the API key, answered with 429: `API_PAYMENTS_PER_MINUTE` (60)
calls a minute to `POST /api/v1/payments`, replays included, checked right after the key;
`DASHBOARD_PAYMENTS_PER_MINUTE` (30) creations a minute from the dashboard and the app; and, on both routes,
`MAX_OPEN_PAYMENTS` (1,000) payments in status `created` at once (`TooManyOpenPaymentsError`; an idempotent
replay is still answered). The cap bounds what one account can pile up for the tick to expire. The defaults
are constants in `src/lib/config.ts`. The per-minute limits are in memory, per server instance.

<a id="priced-payments"></a>

**Priced payments.** `price: { currency: "USD" | "EUR", value }` asks for a sum of money instead of sats:
`value` is integer cents, 100..10,000,000. Each item's `unitPrice` is then in cents too, and the items add up
to `price.value` (422 at `price` otherwise). Both create routes take it, only while
`NEXT_PUBLIC_FIAT_PRICING_ENABLED` is `true`: off (the default), a `price` is answered 422 "Prices in a
currency are not available yet", a replay included. Payments that already have a price keep working.

Creation stores the price and no sats: `amount` and `fee` are null until the buyer registers, and
`rate` is the signed quotes that fixed them (null before, and always for a sats payment). Neither the oracle
nor the operator is asked, so the minimum below is not checked at creation. The link's pin commits to the
currency and the cents ([checkout.md](checkout.md#the-payment-link)). The published API reference does not
describe `price` yet: `price` and `rate` are documented as null. The rate: [checkout/rates.md](checkout/rates.md).

**Minimum amount.** The amount is refused (422, with `minimum` in the JSON) unless
`amount − fee − 4 × maxRenewFee ≥ dust`, with `maxRenewFee = ceil(amount × 0.2 %)`: the contract's
own `amountNet` rule (`validatePaymentParams`) which would otherwise fail when the buyer registers.
It is stricter than `amount − fee ≥ dust` (`assertPayable`). `minimumPayableAmount` /
`isPayableAmount` live in `src/lib/contract/fee.ts`. `minimum` is the smallest payable amount; the
rule is not monotonic (the renewal cap rounds up), so a few slightly larger amounts may still be
refused.

**Idempotency.** `(merchantPubkey, idempotencyKey)` is unique and `requestHash` holds the sha256 of
the canonical JSON of the parsed body (keys sorted, so key order does not matter; stored encrypted). A lookup answers
the common replay; under concurrency the unique constraint decides: the loser catches the violation
and re-reads the winner's row, then compares hashes (equal: 200 with the same payment; different:
422). Keys are scoped per merchant. Without the header every call creates a payment.

Amounts are `Int` columns (32-bit), hence the 2,000,000,000 sat cap.
