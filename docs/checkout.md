# Domain `(checkout)` — Hosted checkout

The buyer's side of a payment (spec 7.3). Public: no account, no session. The buyer opens the
`checkoutUrl` a merchant got from `POST /api/v1/payments` and presses Continue: the browser derives a
key from a fresh **receipt code** and registers it (refunds go to that key's own wallet address, so
there is no refund address to enter), **verifies the contract the server built**, has the buyer save
the receipt code (and type one group of it back), and only then shows the payment QR. The receipt
page `/receipt/[id]` (spec 7.5, [below](#receipt-page)) carries no secret: the buyer unlocks it by
typing or scanning the code. It follows the payment, lets the buyer pay from it (also later), release
it, renew its coin and collect refunds from the refund wallet.

The rule: the browser never trusts the server for anything about funds. A malicious server can
refuse service (404, 409, 503, a wrong contract), but any contract that would pay someone else,
another amount, under another arbiter or on another operator is **blocked**: no QR, no address.

## Pages

`src/app/(checkout)/layout.tsx` is a public, single-column layout (`src/proxy.ts` does not gate
`/pay/*` or `/receipt/*`).

| Route           | Page                    | Component                                                                                              |
| --------------- | ----------------------- | ------------------------------------------------------------------------------------------------------ |
| `/pay/[id]`     | `pay/[id]/page.tsx`     | `Checkout` (`src/components/checkout.tsx`), behind `Suspense` (`use(params)`)                          |
| `/receipt/[id]` | `receipt/[id]/page.tsx` | `Receipt` (`src/components/receipt.tsx`), behind `Suspense`; unlocked by the code (`useReceiptUnlock`) |

`Checkout` computes one stage and renders it with `match()`; every stage except `pay` is blocking:

| Stage          | When                                                                                                                  | Shows                                                                                                                |
| -------------- | --------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `loading`      | view, config, operator info or the local record not loaded yet                                                        | skeleton                                                                                                             |
| `error`        | 404: "Payment not found"; any other failure to load the view, the config or the operator info: "could not load"       | error, nothing to pay                                                                                                |
| `settled`      | status `paid`, `released`, `refunded`, `disputed`, `resolved`                                                         | "Payment received", link to `successUrl?payment_id=`                                                                 |
| `underpaid`    | `awaiting_payment` or `expired` with a `paidAmount` (a coin short of the amount, flag `underpaid`)                    | "received X of Y, do not pay again, contact the merchant"; no QR                                                     |
| `expired`      | status `expired`, or `created` past `expiresAt` (browser clock)                                                       | "expired, do not pay"                                                                                                |
| `storage`      | `localStorage` not writable (private mode)                                                                            | error: the key cannot be kept                                                                                        |
| `arbiter`      | the arbiter key differs from this browser's pin (or none can be trusted)                                              | error with pinned and reported keys                                                                                  |
| `start`        | no contract yet                                                                                                       | `CheckoutStartStep`: one **Continue to payment** button                                                              |
| `foreign`      | a contract exists but its `buyerPubkey` is not this browser's key                                                     | error: started in another browser                                                                                    |
| `verifying`    | `verifyPaymentContract` running                                                                                       | spinner                                                                                                              |
| `blocked`      | verification returned mismatches                                                                                      | error listing each mismatch (`MISMATCH_LABELS`)                                                                      |
| `unverifiable` | verification threw or returned no verdict                                                                             | error "could not be verified", reload to retry                                                                       |
| `receipt`      | verified, a legacy record (before receipt codes) still holds a private key                                            | `ReceiptLinkStep`                                                                                                    |
| `receipt-code` | verified, the stored record holds a receipt code (a code that cannot be read or built into the PDF is `unverifiable`) | `ReceiptCodeStep`: the code, Copy, PDF receipt (`receiptPdfData`), warning; Continue only after typing the 8th group |
| `pay`          | verified, receipt code (or legacy link) confirmed saved                                                               | `CheckoutPayStep` (QR)                                                                                               |

`CheckoutSummary` shows the merchant (identicon of its pubkey, name), the description, the amount,
the fee policy and the dispute window. Before verification the name and amounts are marked "not yet
verified" (the server's claim); after it they come from the verified contract and the merchant's
signed payout body.

## Flow

1. **Load** (`src/hooks/checkout.ts`): `useCheckoutView` (`GET /api/pay/[id]`, polled every 10 s
   while `awaiting_payment`), `useGatewayConfig` (`GET /api/public/config`; the arbiter key is
   pinned TOFU **in the query function, before it is used for anything**, `trustedArbiter` is null
   on a mismatch), `useOperatorInfo` (`getOperatorInfo()` called **from the browser straight to the
   operator**, never through the gateway), `useCheckoutKeys` (the `pay:<id>` attempts).
2. **Start** (`CheckoutStartStep`): no input. There is no refund-address field: the refund goes to
   the buyer key's own wallet address on this operator (`walletAddressForKey`,
   `src/lib/refund-wallet.ts`).
3. **Register** (`useRegisterBuyer`): a **fresh receipt code per attempt** (`newReceiptCode`, 128
   random bits; the key derives from it and the payment id with HKDF, `receiptKeyFromCode`); the
   attempt `{ pubkey, code, kind: "code", refundAddress, registeredAt }` is **appended to `pay:<id>` before
   anything is sent and never rewritten**, then `postSigned("/pay/<id>/contract", { pubkey,
buyerRefundAddress })` is signed with that key (`buyerRefundAddress` is the derived wallet address;
   the server still takes any address on the operator, so older clients and scripts keep working).
   The view is refetched. If the request fails (for example a 409 because an earlier attempt
   committed and its response was lost) but the view's contract names one of this browser's keys,
   the registration is ours: the mutation resolves and the page goes on to verify it.
4. **Verify** (`useContractVerification` → `verifyPaymentContract`, see
   [contract.md](contract.md#how-the-buyers-browser-verifies-a-contract)): only for a contract whose
   `buyerPubkey` is one of this browser's keys, against **the values that very attempt sent**
   (`findCheckoutKey`), so a retry can never leave the contract blocked on `claimAt` or
   `buyerRefundScript`. For a code record it also passes `refundToBuyerKey`: the contract's refund
   script must be the buyer key's own wallet address (`refundsToBuyerKey`), or the contract is
   blocked. The view's `contractVersion` picks the artifacts from the app's own registry (an
   unknown version is a mismatch). Any mismatch is the `blocked` stage.
5. **Receipt code** (`ReceiptCodeStep`): the code `XXXX-…-XXXX-CCCC` (`formatReceiptCode`: 8 groups
   of the 128-bit code, then a 16-bit check group), shown with Copy and a **PDF receipt** built in
   the browser (`receiptPdfData`, `buildReceiptPdf`, `src/lib/receipt-pdf.ts`: payment, merchant,
   amount, the code and a QR of it; nothing is uploaded; text is WinAnsi-safe, `winAnsiSafe`, so
   Latin-1 names such as "Caffè" print as they are and anything else becomes "?"; the code step's
   data is memoised, `receiptCodeStepData`, as it re-verifies the payout signature). The code is shown
   in 4-character groups that only wrap after a dash. The code is the buyer's only copy of the
   key and of the refunds, so Continue stays disabled until the buyer **types group 8 back**
   (`codeGroup`). Continuing calls `confirmReceiptSaved`, which keeps only the registered attempt
   **without its code and private key** (`{ pubkey, refundAddress, registeredAt, kind }`) and drops the
   other attempts with their keys. A record from before receipt codes (a stored private key) shows
   the legacy `ReceiptLinkStep` instead: `/receipt/<id>#k=<hex private key>` (`receiptLink`), copy
   or download, "I saved the receipt link" gates Continue, same `confirmReceiptSaved`.
6. **Pay** (`CheckoutPayStep`): QR of the Arkade address or of a BIP21 URI
   `bitcoin:?ark=<address>&amount=<BTC>` (`satsToBtc`, integer arithmetic), both built **only from
   the verified result** (re-derived address, verified amount), never from the server's raw values.
7. **Detection** is the watcher's job (`awaiting_payment → paid`, [lifecycle.md](lifecycle.md)): the
   tick, or `GET`/`POST /api/pay/[id]/sync` for this payment now. While the status is
   `awaiting_payment`, `useCheckoutView` polls every 10 s and `POST`s `/sync` before each refetch
   (errors, e.g. the 429 of the per-IP limit, are ignored), so the page shows `settled` without
   waiting for the tick.

**Reload mid-checkout** (Review Focus 1): the attempts in `pay:<id>` survive, so the page restores
the key, re-verifies the same contract and shows the same code and address. After the code is saved,
the non-secret part of the record is enough to verify again (the QR comes back; the code does not,
it is the buyer's copy). Without any record (another browser), the page is the `foreign` stage:
no address is ever shown for a contract this browser did not register.

## Receipt page

`/receipt/<id>` (`Receipt`, `ReceiptReleaseCard`). The key comes from `useReceiptUnlock`
(`src/hooks/checkout.ts`), held in React state only (never storage, a URL or a log): (1) a `pay:<id>`
record of this browser that still holds a code or private key, no prompt; (2) a legacy `#k=<hex>`
fragment (`parseReceiptKey`), read once and removed from the address bar; (3) a receipt code typed,
pasted or scanned (QR, only where `BarcodeDetector` exists) in `ReceiptCodeForm`. "Lock receipt"
forgets 2 and 3. The form checks the format and the check group (`parseReceiptCode`): a mistyped code
is reported as "Check the code for a typo" and never stored; the 16-bit check catches all but about 1
in 65,536 wrong codes, so a mistyped code that passes it simply derives another key, which the page
refuses as below. A code of another payment shows "This code is not this payment's"; verification
passes `refundToBuyerKey` for a code-derived key. Which key wins when several exist: `pickReceiptKey`
(the one that matches the contract's `buyerPubkey`, local record first, so a stale local attempt never
blocks a typed code or a legacy link). The page loads the same public view, config and
operator info as the checkout.

- **Read-only** without a key (or with a malformed one): merchant, description, amount, status,
  an underpaid note, and the time left to `claimAt` ("released automatically in …"). A key whose
  pubkey is not the contract's `buyerPubkey` is refused ("not this payment's").
- **With the key**, the contract is verified in this browser (`useContractVerification` →
  `verifyPaymentContract`) against the unlocked key (local record, receipt code, or a legacy link) and, when this browser has the
  checkout record for that key (`pay:<id>`), its refund address and registration time ("Verified
  in this browser"); otherwise against the key alone, with the refund address and `claimAt` as the
  gateway reports them ("Contract verified against your receipt key": the page says this browser
  did not verify those, shows the refund address and the badge reads "key verified"). Pin
  mismatch, mismatches or no verdict block everything below. Nothing is signed for an unverified
  contract.
- **Pay from the receipt** (`receiptPayGate`, `src/lib/receipt-pay-gate.ts`, on top of
  `receiptPayStage`): once the contract is verified in this browser and the status is
  `awaiting_payment` with no `paidAmount`, the page renders `CheckoutPayStep` (the same QR and BIP21
  as the checkout, built only from the verified result: re-derived address and verified amount), so
  the buyer can pay later or from another device with the receipt code. It never renders for an
  unverified contract or a foreign key, and two gates come first:
  - **Save the code first.** When the key comes from this browser's `pay:<id>` record that still
    holds its code (source `local`), the page shows the checkout's `ReceiptCodeStep` instead (type
    the 8th group, same `confirmReceiptSaved`); a legacy record that still holds a private key shows
    `ReceiptLinkStep`. Confirming drops the code (or key) from storage but keeps the key in memory
    (`unlockWithCode`, `keepLegacyKey`), so the receipt goes on to the QR. The record's `kind:
"code"` survives the save, so `refundToBuyerKey` and the verification do not change (no re-run).
  - **No checkout record: `claimAt` must be fresh.** Without this browser's record, `claimAt` is
    the gateway's word. The QR is shown only when `claimAt − disputeWindowSec ≥ now −
checkoutTtlSec − CLAIM_AT_TOLERANCE_SEC` (this browser's clock; `checkoutTtlSec` from
    `GET /api/public/config`): a buyer registers within the checkout TTL, so an older start means a
    dispute window shorter than published. Otherwise the pay step is blocked with the `claimAt`
    mismatch ("Pay from the browser where you started the checkout, or ask the merchant for a new
    payment link"). Signing paths on an existing coin (release, dispute, renew, refund offer) are
    unchanged.

  The page uses `useCheckoutView`, so the 10 s poll and `/sync` apply: it moves to the paid state by
  itself. For `expired` without a coin, or `created` past `expiresAt`, it shows "This checkout has
  expired ... Do not pay" instead (also before any contract exists). The pay step replaces the release
  card while no coin exists.

- **The release card** is shown only while the coin can still move (`receiptActsOnCoin`,
  `src/lib/payment-status.ts`: `awaiting_payment`, `expired` with an underpaid coin, `paid`);
  otherwise one neutral line ("This payment is released: there is nothing to sign with this
  receipt").
- **The coin** (`useReceiptCoin` → `receiptCoins`, `src/lib/contract/spend.ts`): the unspent coins
  at the **verified** open script, read from the operator's indexer; the one acted on is the
  watcher's `coinOutpoint` when it is among them, else the only funded one; none or several → "no
  coin to act on, contact the merchant". More than one funded coin: "You paid more than once",
  every funded coin listed (value, outpoint, which is this payment's), ask the merchant to refund
  the others before `claimAt` (after it they are claimed with this one).
- **Release now** (status `paid`, confirmation dialog listing the exact outputs of the release
  built from the verified params and the coin: to the merchant, the gateway fee, any overpayment
  back to the refund address; `useBuyerRelease`). `release` needs the buyer and the operator only
  ([contract.md](contract.md#spend-builders)), so on the current contract version this browser
  submits it itself: the coin is re-read by outpoint (`readContractCoin`, must be at the verified open
  script), `buildSpend("release")` from the verified params, `submitRelease` (`.send()` with the
  receipt key) to the operator, then `POST /api/pay/<id>/sync` so the page reads it now. The merchant
  does nothing and is paid at once. The confirmation is final ("cannot be undone"); a coin the operator
  reports spent in the meantime is refused ("reload the receipt").
  **Legacy contract versions** (payments created before `release` became buyer-only,
  `verified.version.buyerOnlyRelease` false, [contract.md](contract.md#contract-versions)): one round
  (R-P2-32) as before: `presignRelease` signs input 0 of the Arkade transaction and of every checkpoint
  with the receipt key, and `POST /api/pay/<id>/release` stores them, signed by the same key; the
  merchant's dashboard co-signs, submits and finalizes ([merchant.md](merchant.md#payments-dashboard)).
  Once stored the card says so ("Sign the release again" re-signs); a renewal (or a dispute) moves the
  coin: the watcher drops the stored release, and the card offers "Release now" again.
- **Renew now** when the coin is within `renewalWindow` of its batch expiry (otherwise "renewal opens
  …"): the keyless `useRenewCoin` (the renewal job does the same every 15 minutes).
- **Settle now** once `claimAt` has passed on a `paid` payment (`ClaimNowButton`, the keyless
  `useClaimCoin`): submits the `claim` the tick would, paying the merchant without waiting for it.
- **Dispute path overview**: [contract/dispute.md](contract/dispute.md).
- **Partial refund offered by the merchant** (`ReceiptRefundOfferCard`, `useRefundOffer`, `useOfferCoin`,
  `useAcceptPartialRefund`): when the view's `refundOffer` is set (status `paid` or `disputed`) and the
  contract is verified, the card lists the **exact outputs** of the refund this browser builds itself
  (`buildSpend("partialRefund")` from the verified parameters, the offer's `merchantShare` and the coin read from
  the operator's indexer by `coinOutpoint`, at the open or the disputed script). "Accept partial refund" opens a
  confirmation; on "Sign and accept" the coin is re-read, the build must equal the reviewed outputs, and
  `cosignPartialRefund` requires the merchant's transaction and checkpoints to have this build's txids and the
  merchant's signature, signs its own build with the receipt key, submits and finalizes (one round, the merchant
  signed first, [merchant.md](merchant.md#partial-refund)); then `POST /api/pay/<id>/sync`. A mismatch is shown
  (`ReleaseMismatchError`: "does not match the refund shown"; `ReleaseStaleCoinError`: "the merchant must sign
  again"); nothing is signed. After a dispute the same offer settles it without the arbiter. Once settled,
  the summary shows what went back to the buyer (`refundedAmount`).
- **Refund wallet** (`ReceiptRefundWalletCard`, `useRefundWallet`, [wallet.md](wallet.md#refund-wallet-on-the-receipt)): shown only for a verified contract whose refund script is the key's own wallet address; the balance, **Send to my wallet** and **Renew** for coins close to expiry.
- **Dispute chat**: once a dispute is opened (`CheckoutView.disputeOpened`) and the contract is
  verified, `DisputeChatThread` shows the E2E chat with the merchant and the arbiter, keyed by the
  receipt key and the verified contract's merchant and buyer keys ([crypto/chat.md](crypto/chat.md)).
- **Open a dispute** (`ReceiptDisputeDialog`, `useOpenDispute`): offered only while the status is
  `paid`, the contract is verified, the receipt key is the buyer's and this browser's clock is
  before `claimAt` (afterwards a neutral line says the window ended). The dialog warns that the
  whole coin moves to the arbiter-controlled `PaymentDisputed` contract and cannot be undone, lists
  the one output, and takes a reason (1..2,000 characters). The browser re-reads the coin by
  outpoint (`readContractCoin`, must be at the open script), builds `buildSpend("dispute")` from the
  verified params and the `disputeScript` it **derived itself** (`verified.derived`, never the
  server's), and `submitDispute` (`.send()` on a client with the receipt key; the leaf needs buyer
  and operator) submits it. Only then is the reason posted (below). If the operator accepted but
  the post failed, `DisputeReasonNotSentError` carries the txid: the dialog says the dispute is
  open on-chain and retries only the reason. The status moves only when the watcher sees the
  transaction (`paid` → `disputed`, `payment.disputed` webhook); the hook asks `/sync` to read it now.
  Once the reason is stored the view's `disputeOpened` is true and the card shows "Dispute opened".

**`POST /api/pay/[id]/dispute`** (`src/app/api/pay/[id]/dispute/route.ts`): `signedRoute`, signer
`payment-buyer`, body `{ reason, txid }` (`disputeSchema`: reason trimmed, 1..2,000 characters;
txid 64 hex), `maxBytes` 16 KiB, own rate-limit bucket `dispute` (10/min per IP). The `SignedAction`
keeps its body (reason and txid are the buyer's signed evidence). `storeDispute`
(`mutations-dispute.ts`) is a compare-and-set `updateMany where { id, disputeActionId: null,
status in (paid, disputed), claimAt > now }` setting `disputeReason` and `disputeActionId`: only the
first reason is kept, and the status is never changed here. The admin's dispute detail shows it
([admin.md](admin.md)). The server does not check that `txid` exists: the reason is only a note,
the funds moved (or not) on the operator.

| Status | When                                                                              |
| ------ | --------------------------------------------------------------------------------- |
| 200    | Stored (`{ ok: true }`)                                                           |
| 400    | Body is not JSON                                                                  |
| 401    | Not signed by the payment's buyer key (or headers, freshness)                     |
| 404    | Unknown payment                                                                   |
| 409    | No buyer; not `paid`/`disputed`; after `claimAt`; a reason already stored; replay |
| 413    | Body over 16 KiB                                                                  |
| 422    | Body schema                                                                       |
| 429    | Rate limit                                                                        |

**`GET /api/pay/[id]/refund-offer`** (`src/app/api/pay/[id]/refund-offer/route.ts`, public): the merchant's stored
partial refund while the payment is `paid` or `disputed`, `{ merchantShare, psbt, checkpoints }` (the merchant's
signatures only, useless without the buyer's), `getPublicRefundOffer`; 404 when there is none. Nothing in it is
trusted: the receipt rebuilds the spend.

**`POST /api/pay/[id]/release`** (legacy relay, `src/app/api/pay/[id]/release/route.ts`; only for payments on a
contract version whose `release` needs the merchant too, the current version answers 409: the buyer releases
alone): `signedRoute`, signer
`payment-buyer` (the payment's `buyerPubkey`, [auth/flows.md](auth/flows.md)), body
`{ psbt, checkpoints }` (`buyerReleaseSchema`: base64 PSBTs ≤ 8,000 characters, 1–4 checkpoints;
`maxBytes` 48 KiB; a release measures about 3 KB: one ~1,500-character PSBT and one checkpoint),
own rate-limit bucket `release` (10/min per IP, checked before the payment lookup).
`storeBuyerRelease` writes JSON `{ psbt, checkpoints }` to `Payment.buyerReleasePsbt` by
compare-and-set on `status = paid` (a later call replaces it), and in the same transaction writes
the `payment.release_signed` webhook event (status unchanged) so the merchant's server learns it
must co-sign ([merchant/webhooks.md](merchant/webhooks.md)). That column is the evidence: the
request's `SignedAction` row keeps only the body hash (`storeBody: false`), so the PSBTs are not
stored twice. The server validates nothing else: it cannot move funds with it, and the
merchant's browser refuses anything that is not exactly the release it builds.

| Status | When                                                                                                           |
| ------ | -------------------------------------------------------------------------------------------------------------- |
| 200    | Stored (`{ ok: true }`)                                                                                        |
| 400    | Body is not JSON                                                                                               |
| 401    | Not signed by the payment's buyer key (or headers, freshness)                                                  |
| 404    | Unknown payment                                                                                                |
| 409    | No buyer registered; the payment is not `paid`; the contract is released by the buyer alone (no relay); replay |
| 413    | Body over 48 KiB (nothing stored)                                                                              |
| 422    | Body schema                                                                                                    |
| 429    | Rate limit (before the payment lookup, nothing stored)                                                         |

## Buyer key storage (`src/lib/checkout-key.ts`)

`pay:<id>` = `{ keys: CheckoutKeyRecord[] }`, one entry per registration attempt, oldest first, at
most `MAX_CHECKOUT_ATTEMPTS` (5). A record holds `pubkey`, `refundAddress`, `registeredAt`, `kind:
"code"` for a code-born attempt (kept after the save, also inferred for older code records; absent on
legacy ones) and, until the code is saved, the 32-hex `code` (or, legacy, a `privateKey`). The code module is
`src/lib/receipt-code.ts` (`newReceiptCode`, `formatReceiptCode`, `parseReceiptCode`,
`receiptKeyFromCode`, `codeGroup`).

| Function                               | Does                                                                           |
| -------------------------------------- | ------------------------------------------------------------------------------ |
| `newBuyerKey()`                        | random secp256k1 key, `{ privateKey, pubkey }` (legacy attempts only)          |
| `addCheckoutAttempt(id, r)`            | append an attempt; false when storage is unavailable                           |
| `readCheckoutKeys(id)`                 | the valid attempts (an entry whose private key is not its pubkey's is ignored) |
| `findCheckoutKey(records, pubkey)`     | the attempt that used `pubkey`, or null                                        |
| `recordPrivateKey(record, id)`         | the attempt's key: stored (legacy), derived from its `code`, or null           |
| `forgetCheckoutPrivateKey(id, pubkey)` | keep only that attempt, without `privateKey` and `code` (code saved)           |
| `nextLegacyRead(current, parsed)`      | the legacy fragment state after one read; idempotent under StrictMode          |
| `pickReceiptKey({ … })`                | which key the receipt page uses: local, legacy link or typed code              |
| `receiptUrl(origin, id)`               | `<origin>/receipt/<id>` (no secret)                                            |
| `receiptLink(origin, id, k)`           | legacy `<origin>/receipt/<id>#k=<k>`                                           |
| `parseReceiptKey(hash)`                | legacy `#k=<hex>` → `{ privateKey, pubkey }`, or null (malformed, invalid key) |
| `isStorageWritable()`                  | write-then-remove probe; leaves nothing behind                                 |

Every storage access is wrapped in try/catch; the page treats unwritable storage as blocking.

## Server: register the buyer

`POST /api/pay/[id]/contract` (`src/app/api/pay/[id]/contract/route.ts`): `signedRoute`, signer
`body-pubkey`, body `{ pubkey, buyerRefundAddress }` (`registerBuyerSchema`), own pre-storage rate
limit bucket `checkout` (10/min per client IP, see [auth/flows.md](auth/flows.md)). Backend
`registerBuyer(paymentId, buyerPk, buyerRefundAddress, action)` (`mutations-checkout.ts`):

1. the payment must be `created` and not past `expiresAt`, and its stored `artifact` /
   `disputedArtifact` must equal the CURRENT artifacts bundled in this app (409 otherwise: a new
   registration is only on the current contract version; a payment created on an older version
   cannot be registered, but one already registered keeps working with its own version's artifacts,
   [contract.md](contract.md#contract-versions));
2. the fee settings are the arbiter-signed action **frozen with the payment at creation**
   (`Payment.feeActionId`, spec 6 "feePercent is frozen at creation"), re-verified against
   `ADMIN_PUBKEY` and required to carry the payment's `feeBps` (409 otherwise). A later fee change
   by the admin does not affect open payments: they keep their rate and their fee address
   (payments created before the column existed fall back to the current action);
3. the merchant's settings action must verify as a **payout-only** body (`verifyPayoutAction`);
4. payout, fee and refund addresses must be on the operator's key (`isOnOperator`, operator info from
   `getOperatorInfo()`);
5. `buildPaymentParams` with `ADMIN_PUBKEY` as `arbiterPk`, `claimAt = now + dispute window`,
   `arbitrateBy = claimAt + arbitration`, `renewalWindow` from `RENEW_WINDOW_HOURS` (all
   `gatewayTiming()`, seconds), `paymentRef` from `(merchantPk, id, reference, nonce)`, dust from
   the operator and `BATCH_LIFETIME_SEC`; the computed fee must equal the stored `fee` (409
   otherwise: only a changed operator dust can cause it);
6. `deriveContract`, then a compare-and-set `updateMany where { id, status: created, expiresAt > now }`
   sets `awaiting_payment`, `buyerPubkey`, `buyerRefundAddress`, `buyerActionId` (the signed
   request), `payoutActionId` (the merchant's settings action of step 3, frozen like the fee
   action), `contractAddress`, `contractParams` (JSON text), `disputeScript` and `contractLeaves`
   (what the watcher reads instead of deriving, [lifecycle.md](lifecycle.md)), `claimAt`,
   `arbitrateBy`. If another
   registration won, the loser gets 409 (or 410 if it expired meanwhile).

Response `{ params, address, nonce }`.

| Status      | When                                                                                                                                                                                                                         |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 200         | Registered: the contract is frozen                                                                                                                                                                                           |
| 401/400/413 | Signature, nonce, body (see [auth/flows.md](auth/flows.md))                                                                                                                                                                  |
| 404         | Unknown payment id                                                                                                                                                                                                           |
| 409         | Not `created` (a buyer already registered, or paid/settled); another contract version; frozen fee action unverifiable; operator dust changed; merchant payout settings unverifiable or on another operator; replayed request |
| 410         | Past `expiresAt`, or status `expired`                                                                                                                                                                                        |
| 422         | Body schema; refund address not on this operator                                                                                                                                                                             |
| 429         | Rate limit (before anything is stored)                                                                                                                                                                                       |
| 503         | Gateway not configured (no `ADMIN_PUBKEY`, no valid signed fee address, fee address on another operator)                                                                                                                     |

Anyone holding the payment link can register first (the link is the capability). The legitimate
buyer then sees the `foreign` stage and pays nothing; the merchant can issue a new link.

## Server: public view

`GET /api/pay/[id]` (`src/app/api/pay/[id]/route.ts`) → `getCheckoutView` (`query-checkout.ts`),
404 for an unknown or malformed id. Returns `CheckoutView`: `id`, `status`, `amount`, `fee`,
`feeBps`, `description`, `reference`, `nonce`, `expiresAt`, `successUrl`, `cancelUrl`, `network`,
`merchant { pubkey, displayName, payoutAction }` (`payoutAction`: the settings action frozen at
registration, `Payment.payoutActionId`, so a later payout change does not make an open payment's
checkout or receipt look tampered; before registration, and for payments registered before the
column existed, the merchant's current one), `feeAddressAction` (the action frozen with the
payment), `paidAmount` (the payment's coin as the watcher saw it, or null), `coinOutpoint` (the coin
the watcher follows), `contractVersion` (the hash of the payment's stored artifacts, a label the browser looks up in its own bundled registry: [contract.md](contract.md#contract-versions)), `buyerRelease` (legacy: true once the buyer stored a signed release that parses, `parseBuyerRelease`), `refundOffer` (`{ merchantShare }` once the merchant offered a partial refund, else null; the PSBTs only through the endpoint above), `refundedAmount` (sats the buyer received on `refunded`), `disputeOpened` (true once the buyer's reason is stored; the reason is never public), and `contract { params,
address, buyerPubkey, buyerRefundAddress, claimAt, arbitrateBy }` once registered (else null).

Never returned: the webhook URL or secret, `metadata`, the idempotency key, the artifacts.
`payoutAction` is published **only when its signed body is exactly `{ displayName, payoutAddress }`**
(`isPayoutOnlyAction`): settings saved before the payout/webhook split also carried `webhookUrl` in
the same signed body, and the signed bytes cannot be trimmed. Such a merchant gets `payoutAction:
null` (the checkout blocks with a `merchantScript` mismatch and registration answers 409) until it
saves its settings again.

## Resource → endpoint → backend

| Resource        | Hook (`src/hooks/checkout.ts`)                             | Endpoint                                                                                            | Backend                                                                          |
| --------------- | ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Checkout view   | `useCheckoutView`                                          | `GET /api/pay/[id]` (public)                                                                        | `getCheckoutView` (`query-checkout.ts`)                                          |
| Gateway config  | `useGatewayConfig`                                         | `GET /api/public/config` (public)                                                                   | `getPublicConfig` (`query-settings.ts`)                                          |
| Operator info   | `useOperatorInfo`                                          | operator `GET /v1/info` (from the browser)                                                          | —                                                                                |
| Register buyer  | `useRegisterBuyer` (`postSigned`)                          | `POST /api/pay/[id]/contract` (signed, `body-pubkey`)                                               | `registerBuyer` (`mutations-checkout.ts`)                                        |
| Verify contract | `useContractVerification`                                  | none (in the browser)                                                                               | `verifyPaymentContract` (`src/lib/contract/verify.ts`)                           |
| Sync now        | `useCheckoutView` (each poll while awaiting)               | `GET`/`POST /api/pay/[id]/sync` (public, per-IP limit)                                              | `syncPublicPayment` (`mutations-sync.ts`, [lifecycle.md](lifecycle.md))          |
| Receipt coin    | `useReceiptCoin`                                           | operator indexer `getVtxos` (from the browser)                                                      | —                                                                                |
| Buyer release   | `useBuyerRelease` (`submitRelease`; legacy: `postSigned`)  | the operator, then `/sync`; legacy versions: `POST /api/pay/[id]/release` (signed, `payment-buyer`) | `storeBuyerRelease` (`mutations-checkout.ts`)                                    |
| Refund offer    | `useRefundOffer`, `useOfferCoin`, `useAcceptPartialRefund` | `GET /api/pay/[id]/refund-offer` (public); the operator (`submitTx`/`finalizeTx`), then `/sync`     | `getPublicRefundOffer` (`query-checkout.ts`), `cosignPartialRefund` (`spend.ts`) |
| Renew now       | `useRenewCoin` (`src/hooks/payments.ts`, no key)           | the operator (intent), then `/sync`                                                                 | `submitUnsigned` (`src/lib/contract/spend.ts`)                                   |
| Open dispute    | `useOpenDispute` (`postSigned`, key in the browser)        | the operator (`dispute`), `POST /api/pay/[id]/dispute` (signed, `payment-buyer`)                    | `submitDispute` (`spend.ts`), `storeDispute` (`mutations-dispute.ts`)            |

`GET /api/public/config` also publishes `timing: { disputeWindowSec, arbitrationSec,
renewalWindowSec, checkoutTtlSec }` (`gatewayTiming()` in `src/lib/config.ts`), which the browser
checks the contract's dates against (`checkoutTtlSec`, from `CHECKOUT_TTL_MINUTES`: the receipt's
fresh-`claimAt` rule above).

## Entities

`Payment` (see [merchant.md](merchant.md#public-api-create-and-read-payments)) gains, at
registration: `status = awaiting_payment`, `buyerPubkey`, `buyerRefundAddress`, `buyerActionId` (FK
`SignedAction`, the buyer's signed registration: evidence of the key and refund address the buyer
chose), `contractAddress`, `contractParams`, `disputeScript`, `contractLeaves`, `claimAt`,
`arbitrateBy`.

## Environment

`NEXT_PUBLIC_ARK_OPERATOR_URL` is read by both the server and the buyer's browser (one source, so
both derive against the same operator). Being `NEXT_PUBLIC_`, it is **inlined into the client bundle
at build time**: changing it at runtime changes the server's value only, and the browser keeps the
old operator until the app is rebuilt (the checkout would then block every contract on `operator` /
`address`).
