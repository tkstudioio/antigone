# Domain `(admin)` — Gateway owner area

The gateway owner is the **admin** and also the dispute **arbiter**: the `ADMIN_PUBKEY` env value
(public key only, see `src/lib/backend/admin-key.ts`) is both the `isAdmin` check at login and the
arbiter key every payment contract will carry. The server never holds the matching private key.

Built so far: the admin shell (sidebar) and the fee percentage and signed fee address (Task 2.4), and the merchants list with suspension (Task 3.2).
The disputes list and detail (read-only, Task 3.3) are built; the verdict form and its signing (Task 3.4, 4.3) are built.

## Pages

`src/app/(admin)/layout.tsx` wraps every page in the same shell as the merchant area
(`AdminShell`, `src/components/admin-shell.tsx`, on the shared `AppShell`, see [merchant.md](merchant.md#pages)) and is the second gate:
`src/proxy.ts` redirects non-admin sessions to `/login`, and `AdminGate` (inside `Suspense`, around
the page content only) calls `notFound()` unless the session has `isAdmin`. `AdminShell`
(`src/components/admin-shell.tsx`) lists the pages in its `sections` (add one entry per new page)
and signs out like the merchant sidebar. The **Disputes** entry carries a red count badge of open
disputes (`useOpenDisputeCount`: page 1 of `GET /api/admin/disputes`, its `total`, refreshed every
minute).

| Route                  | Page                           | Component                                                                                                           |
| ---------------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| `/admin/wallet`        | `admin/wallet/page.tsx`        | `WalletOverview`: the arbiter's wallet, where fees and verdict shares land ([wallet.md](wallet.md))                 |
| `/admin/settings`      | `admin/settings/page.tsx`      | `AdminSettingsForm`: fee as a percentage + fee address (signed)                                                     |
| `/admin/merchants`     | `admin/merchants/page.tsx`     | `AdminMerchantsTable` (`?page`, `?search`): merchants, search, suspend/restore via `AlertDialog`                    |
| `/admin/disputes`      | `admin/disputes/page.tsx`      | `AdminDisputesTable` (`?page`, `?filter=disputed\|attention`): by arbitration deadline                              |
| `/admin/disputes/[id]` | `admin/disputes/[id]/page.tsx` | `AdminDisputeDetail` behind `Suspense` (`use(params)`): evidence first, then the verdict form or the signed verdict |

## Disputes (read-only)

`GET /api/admin/disputes?page&filter` (admin session, 20 per page, `adminDisputesQuerySchema`, 422 for
a bad query) lists payments by `arbitrateBy` ascending: the default `filter=disputed` lists status
`disputed`; `filter=attention` lists payments flagged `swept` or `unrolled` (any status; the coin needs a person; `flag` says which, `unrolled` first).
Rows: `{ id, merchantName, amount, fee, disputedAt, arbitrateBy, flag }`; the time left is computed
in the browser (`timeLeft`). `disputedAt` is the row's `updatedAt` (the watcher's last write), since
no column records the dispute time. `GET /api/admin/disputes/[id]` answers 404 unless the payment is
`disputed`, flagged `swept` or `unrolled`, or **was** disputed: it has the `payment.disputed` event the watcher
writes with that status, so a dispute stays readable however it ended (verdict, `fallback`, a refund by the
parties), while a payment with only a buyer's reason does not. A dispute that is over leaves the list and the
sidebar's count. It returns the row fields plus the stored `contractParams`,
`contractAddress`, the coin (`coinOutpoint`, `coinValue` = `paidAmount`, as the watcher stores them),
`reference` and `nonce` (with the id, the inputs of `paymentRef`),
and `disputeReason` / `disputeAction` (set by the buyer's `POST /api/pay/[id]/dispute`, [checkout.md](checkout.md#after-payment); null until the buyer sends a reason, `disputeAction` being that signed request). The detail shows
what the arbiter's browser could check ([below](#what-the-dispute-page-checks)). The E2E chat with the buyer and
merchant ([crypto/chat.md](crypto/chat.md)) is mounted below it (`DisputeChatThread`, the admin's unlocked key; the merchant and buyer keys come from the checked contract only, the arbiter is the pinned key). `pnpm db:seed:dispute` seeds a disputed and a swept payment into the
`DATABASE_URL` database (explicit run only).

The detail also returns `price` and `rate` (null for a sats payment), the gateway's words until checked; the list
shows sats only.

<a id="what-the-dispute-page-checks"></a>

## What the dispute page checks

`useDisputeCheck` (`src/hooks/admin.ts`) runs when the page opens, with the key unlocked in this browser:

1. `verifyDisputeForArbiter`: well-formed parameters that name this key as arbiter and the amount and fee
   shown, a `paymentRef` that binds **this** payment (merchant key, id, reference, nonce) and the
   re-derived address. A failure lists what did not match, and nothing below is opened.
2. The disputed coin, looked up at the **derived** disputed script on the operator's indexer (the
   gateway's outpoint is only a hint, [contract.md](contract.md#timing-bounds)). Once a **funded** coin is,
   or was, there (`provesDispute`) the parameters are those of a real payment. Until then they are only
   **consistent, not proven**: the gateway could have invented the buyer and the merchant and signed the
   reason itself, so the page says so, calls nothing the buyer's and keeps the chat closed
   (`disputeAccess`). A few hundred sats anyone sent to the script prove nothing and are never decided on.

| Shown                                  | Source                                                                                                                                                     |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Buyer's reason                         | the body signed by the contract's `buyerPk` for `POST /api/pay/<id>/dispute` (`verifyDisputeReason`); otherwise the gateway's text, labelled as not proven |
| Merchant and buyer keys, amounts, date | the checked parameters; before the check the card is labelled "As the gateway says"                                                                        |
| Value in the payment's currency        | `checkRate` of `price` and `rate` against the checked contract; otherwise sats only                                                                        |
| Coin and its value                     | the network                                                                                                                                                |
| Verdict signed                         | the record signed by this browser's own key for this payment (`verifyVerdictRecord`); any other is ignored, with a warning                                 |
| How a closed dispute ended             | the spend of the disputed coin, read from the network (`disputeEndOf`)                                                                                     |
| Merchant name, description, status     | the gateway's words, never checked (the status badge follows the network: under review while funds are held there, closed once it shows the end)           |

The verdict form shows for a checked contract as long as a disputed coin is there, even when a verdict of
this arbiter is already recorded (the record moves no money, its spend does), and for a payment the
gateway reports as disputed with no recorded verdict, unless the network shows that it ended. Its choices use
the coin's value on the network; without a coin nothing can be signed. "Go to verdict" shows exactly when the
form does. Several funded coins there, none of them the one the gateway names, keep the dispute open and the page
says so: nothing can be signed until it is clear which one to decide on.

**A closed dispute.** The gateway's status closes a dispute only once the network was read and holds no disputed
funds. The spent coin still proves the contract (`provesDispute`), so the buyer's reason, the
keys and the chat stay as they were. "This dispute is closed" says how it ended: the arbiter's verdict, nobody's
decision (`fallback`), the merchant's refund or a split the parties agreed on; when the spend cannot be read,
only that the funds have moved on. "Go to verdict", the form and the time left are gone (`disputeAccess`,
`closed`), and the server takes no more messages ([crypto/chat.md](crypto/chat.md#who-when)). When the spend cannot be read and
the gateway still says disputed, the dispute is not closed: the page keeps the form and says that no funds to
decide on were found now. An open page
follows by itself: it reads the coin, and an open dispute from the gateway, every minute, and says "Could not
refresh" when that fails over what it already shows.

## Dispute detail layout

**Priced payments.** The arbiter decides in sats: the choices, the typed amount, the split, the signed spend and the
posted `buyerAmount` are all sats. When the rate verifies ([contract.md](contract.md#rate-check)), each sats figure
of the page (title, amount, fee, coin, split, confirmation, signed verdict) carries its value at the payment's rate
beside it (`valueText` / `withValue`, `src/lib/amount-unit.ts`). It never enables or disables anything.

The title is `Dispute · {merchant} · {amount}` (never the raw id); the header has a "Go to verdict" anchor while a verdict is pending. The left column reads in decision order: flags, the buyer's reason (with who signed it), the signed verdict if any, the E2E chat, and **then** the verdict form (`#verdict`). The right column holds the payment facts (the merchant name links to `/admin/merchants?search={pubkey}`) and a collapsed "Technical details" card (contract address and the raw stored parameters, marked as not checked until the check passed).

## Merchants and suspension

`Merchant.suspendedAt` is set (or cleared) by `POST /api/admin/merchants/[pubkey]/suspend`
(`signedRoute`, signer `admin`, body `{ suspended: boolean }`, `suspendMerchantSchema`; 404 for an
unknown or malformed pubkey; 401/403 from the admin guard). A suspended merchant's API keys answer
403 on `/api/v1` (`authenticateApiKey`, [merchant.md](merchant.md#api-keys)); contracts already registered are
unaffected, but its open links take no new buyer (`registerBuyer` answers 409, [checkout.md](checkout.md#server-register-the-buyer))
until it is restored. The list (`GET /api/admin/merchants?page=N`, admin session, 20 per page, newest first)
returns `{ data, total, pageSize }` with `pubkey`, `displayName`, `payoutAddress`, `suspendedAt`,
`createdAt`, `paymentCount`.

The table has a search box (`?search`, name, public key or payout address). The endpoint has **no** search parameter, so a non-empty search reads every page (`useAdminMerchantSearch`, up to 25 pages = 500 merchants) and filters in the browser; without a search the table pages as before. The suspend dialog's confirm buttons read "Suspend merchant" / "Restore merchant" (the action is still signed).

## Verdict (split, signed in the browser)

The whole dispute path (who signs what, the three outcomes, timing): [contract/dispute.md](contract/dispute.md).

`AdminVerdictForm` (`src/components/admin-verdict-form.tsx`), shown on the dispute detail
[as long as there is something to decide](#what-the-dispute-page-checks) (a recorded verdict shows as
"Verdict signed: buyer X, transaction …"): four choices as a radio list, none selected at first (**no side is favoured**: "Review verdict" stays disabled until one is chosen): _Refund buyer in full_ (buyer gets coin − fee), _Pay merchant in full_ (buyer 0), _Split 50-50_ (buyer gets half of coin − fee, rounded down) and _Choose an amount_ (a number input in sats). The merchant, buyer and fee amounts are previewed once a choice exists, and a choice that breaks the split rules (dust, caps) shows the reason. "Review verdict" opens a confirmation
`AlertDialog` ("Send this verdict?", confirm "Send verdict"). States: key locked ("Unlock your key to sign"), identity mismatch (the unlocked key
is not the session's), verifying, not verified (each mismatch listed), could not be checked.

**What the arbiter's browser checks before signing** (`prepareVerdict`, `useVerdictPreview` /
`useSubmitVerdict` in `src/hooks/admin.ts`; nothing is signed on any failure). The arbiter key is the
one unlocked in this browser (`useMerchantKey`, the pubkey derived from the private key), which must
equal the session pubkey:

1. `verifyDisputeForArbiter` (`src/lib/contract/verify.ts`): the stored parameters are well formed,
   `arbiterPk` is this browser's key, `amount`/`fee` equal the ones shown, `paymentRef` binds this
   payment, and
   `deriveContract(params, operatorInfo)` (operator info fetched from the operator by the browser)
   gives the gateway's `contractAddress`.
2. The coin is looked up at the derived disputed script on the operator's indexer (`readPaymentCoins`,
   `pickPaymentCoin`; the gateway's outpoint only chooses among several): unspent, not
   swept, not past its batch expiry, and at the **derived PaymentDisputed script**. That is what
   proves the stored parameters, payees included, are the real on-chain contract: the payee
   scripts are baked into the script, so forged parameters would derive another script. The arbiter
   cannot check the payees against the buyer's or merchant's own evidence (it lacks their keys).
3. `computeVerdictSplit` with the coin's fresh value, then `buildSpend("arbitrate", { split })`; the
   dialog shows these exact outputs. On confirming, the same preparation runs again (a fresh coin)
   and is refused if its outputs differ from the previewed ones.
4. `submitArbitrate` ([contract.md](contract.md#spend-builders)) signs with the arbiter key and
   submits to the operator; then `POST /api/admin/disputes/[id]/verdict` (signed, below) and
   `POST /api/pay/[id]/sync`.

**A disputed coin put on-chain** (`strandedOf`, at the disputed script) takes no verdict: "Go to verdict" and the form
are hidden and the page says that only the merchant and the buyer can move it, together; the chat stays open.

If the operator accepted the spend but the record could not be posted, the page says the verdict is
on the operator with its txid and offers to retry only the record (`VerdictNotRecordedError`); the notice is the
page's, not the form's, which goes away with the coin.
**Known limit:** once the watcher has settled the payment (or the deadline has passed) the server refuses the
record for good (409). The verdict was carried out, but the gateway keeps no record of it: the page stops
offering the retry, says so and shows the transaction id, until it is closed or reloaded.

`POST /api/admin/disputes/[id]/verdict` (`signedRoute`, signer `admin`; non-admin session 403, none
401), body `{ buyerAmount, txid }` (`verdictSchema`: integer 0..2,000,000,000, 64-hex txid; 422
otherwise). `storeVerdict` (`mutations-dispute.ts`) is a compare-and-set on
`verdictActionId = null`, status `disputed` and `arbitrateBy > now`, storing the request's
`SignedAction` id in `verdict_action_id` (the signed body is the evidence). 404 unknown payment;
409 for a second verdict, a deadline in the past, or a payment the watcher does not show as
`disputed` (the browser posts the verdict **before** it asks `/sync`, so its own sync does not move the status first;
the tick can). It never touches the status:
the watcher moves `disputed → resolved` (verdict `arbitrate`, webhook `payment.resolved`) when it
sees the transaction. No per-IP rate limit (admin session). `GET /api/admin/disputes/[id]` also
returns `status` and `verdictAction` (the signed record or null).

`computeVerdictSplit({ value, fee, dust, buyerAmount, amount? })` (`src/lib/verdict.ts`)
returns `{ merchant, buyer, fee, outputs }` (merchant = value − fee − buyer, zero legs omitted) and
throws exactly where `buildSpend("arbitrate")` refuses ([contract.md](contract.md#spend-builders)):
a non-zero leg at or below dust (`CONTRACT_DUST`, 330), a buyer amount above value − fee, a merchant
share above amount − fee unless the buyer gets 0 and the surplus value − amount is at most dust, or
a coin that is only the fee. Nothing is folded or rounded: the arbiter must pick a valid split. A
test cross-checks every returned split against `buildSpend`.

## Entities

`Setting` (`setting` table): one row, `id = 1`. `feeBps` (integer, 0..1000 = 0..10%),
`feeAddressActionId?` (FK `SignedAction`). The fee **address is not a column**: it exists only in
the body of the signed action the row points at, so there is nothing that can drift from the
evidence.

## Signed fee settings and the integrity check

The form takes the fee as a **percentage** (`0`–`10`, up to two decimals, e.g. `2.5`) and converts it to basis points only when saving (`percentToBps` in `src/hooks/admin.ts`; the API and the signed body keep basis points). On first setup the fee address is prefilled with the admin's own wallet address (`useOwnArkadeAddress`, like the merchant payout); there is no "not configured" warning. The integrity banner is the same quiet one as on the merchant pages.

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
| Disputes (list)     | `GET /api/admin/disputes`                    | admin session          | `listAdminDisputes` (`query-admin-disputes.ts`); hook `useAdminDisputes`                          |
| Dispute (detail)    | `GET /api/admin/disputes/[id]`               | admin session          | `getAdminDispute` (`query-admin-disputes.ts`); hook `useAdminDispute`                             |
| Verdict             | `POST /api/admin/disputes/[id]/verdict`      | signed, signer `admin` | `storeVerdict` (`mutations-dispute.ts`); hooks `useVerdictPreview`, `useSubmitVerdict`            |
| Merchants (list)    | `GET /api/admin/merchants`                   | admin session          | `listAdminMerchants` (`query-admin-merchants.ts`); hook `useAdminMerchants`                       |
| Suspend / restore   | `POST /api/admin/merchants/[pubkey]/suspend` | signed, signer `admin` | `setMerchantSuspended` (`mutations-admin-merchants.ts`); hook `useSuspendMerchant` (`postSigned`) |

`GET /api/public/config` is what a buyer's browser reads to verify a payment's fee script:
`arbiterPubkey` is `ADMIN_PUBKEY` (null when unset), `feeAddressAction` the full signed record (null
when not configured), `timing` the gateway-wide contract timing in seconds (`{ disputeWindowSec,
arbitrationSec, renewalWindowSec, payWindowSec }`, `gatewayTiming()` from `DISPUTE_WINDOW_DAYS`,
`ARBITRATION_DAYS`, `RENEW_WINDOW_HOURS`, `PAY_WINDOW_MINUTES`). It is cached (60 s on the CDN, 30 s per instance, [ddos.md](ddos.md#3-caching)), so a
saved fee change shows there within about 2.5 minutes; payments already created carry their own
settings. It is a GET, so `src/proxy.ts` (which only gates mutating
methods) needs no allowlist entry.

Hooks: `src/hooks/admin.ts` (`useAdminSettings`, `useSaveAdminSettings`, `useFeeForm`).
