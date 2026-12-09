# Domain `(checkout)` — Hosted checkout

The buyer's side of a payment (spec 7.3). Public: no account, no session. The buyer opens the
`checkoutUrl` a merchant got from `POST /api/v1/payments`, enters a refund address, and the browser
generates a key, registers it, **verifies the contract the server built**, has the buyer save the
receipt link, and only then shows the payment QR. The receipt page `/receipt/[id]` comes with the
receipt task (spec 7.5).

The rule: the browser never trusts the server for anything about funds. A malicious server can
refuse service (404, 409, 503, a wrong contract), but any contract that would pay someone else,
another amount, under another arbiter or on another operator is **blocked**: no QR, no address.

## Pages

`src/app/(checkout)/layout.tsx` is a public, single-column layout (`src/proxy.ts` does not gate
`/pay/*` or `/receipt/*`).

| Route       | Page                | Component                                                                     |
| ----------- | ------------------- | ----------------------------------------------------------------------------- |
| `/pay/[id]` | `pay/[id]/page.tsx` | `Checkout` (`src/components/checkout.tsx`), behind `Suspense` (`use(params)`) |

`Checkout` computes one stage and renders it with `match()`; every stage except `pay` is blocking:

| Stage       | When                                                                     | Shows                                                |
| ----------- | ------------------------------------------------------------------------ | ---------------------------------------------------- |
| `loading`   | view, config, operator info or the local record not loaded yet           | skeleton                                             |
| `error`     | unknown payment, or config / operator unreachable from the browser       | error, nothing to pay                                |
| `settled`   | status `paid`, `released`, `refunded`, `disputed`, `resolved`            | "Payment received", link to `successUrl?payment_id=` |
| `expired`   | status `expired`, or `created` past `expiresAt` (browser clock)          | "expired, do not pay"                                |
| `storage`   | `localStorage` not writable (private mode)                               | error: the key cannot be kept                        |
| `arbiter`   | the arbiter key differs from this browser's pin (or none can be trusted) | error with pinned and reported keys                  |
| `refund`    | no contract yet                                                          | `CheckoutRefundStep`                                 |
| `foreign`   | a contract exists but its `buyerPubkey` is not this browser's key        | error: started in another browser                    |
| `verifying` | `verifyPaymentContract` running                                          | spinner                                              |
| `blocked`   | verification returned mismatches                                         | error listing each mismatch (`MISMATCH_LABELS`)      |
| `receipt`   | verified, private key still in this browser                              | `ReceiptLinkStep`                                    |
| `pay`       | verified, receipt link confirmed saved                                   | `CheckoutPayStep` (QR)                               |

`CheckoutSummary` shows the merchant (identicon of its pubkey, name), the description, the amount,
the fee policy and the dispute window. Before verification the name and amounts are marked "not yet
verified" (the server's claim); after it they come from the verified contract and the merchant's
signed payout body.

## Flow

1. **Load** (`src/hooks/checkout.ts`): `useCheckoutView` (`GET /api/pay/[id]`, polled every 10 s
   while `awaiting_payment`), `useGatewayConfig` (`GET /api/public/config`; the arbiter key is
   pinned TOFU **in the query function, before it is used for anything**, `trustedArbiter` is null
   on a mismatch), `useOperatorInfo` (`getOperatorInfo()` called **from the browser straight to the
   operator**, never through the gateway), `useCheckoutKey` (the `pay:<id>` record).
2. **Refund address** (`CheckoutRefundStep`, `useRefundAddressForm`): an Arkade address of the
   network whose operator key is the browser's operator `signerPubkey` (`isOnOperator`).
3. **Register** (`useRegisterBuyer`): generate the key (`newBuyerKey`, or reuse the key of an earlier
   attempt in this browser), **store it under `pay:<id>` before sending anything** with the refund
   address and `registeredAt` (unix seconds), then `postSigned("/pay/<id>/contract",
{ pubkey, buyerRefundAddress })` signed with that key. The view is refetched.
4. **Verify** (`useContractVerification` → `verifyPaymentContract`, see
   [contract.md](contract.md#how-the-buyers-browser-verifies-a-contract)): only for a contract whose
   `buyerPubkey` is this browser's key. Any mismatch is the `blocked` stage.
5. **Receipt link** (`ReceiptLinkStep`): `/receipt/<id>#k=<hex private key>` (`receiptLink`), copy
   or download as a `.txt`. The key is in the fragment, so it never reaches a server. "I saved the
   receipt link" gates the Continue button; continuing calls `confirmReceiptSaved`, which **drops
   the private key** from `pay:<id>` and keeps `{ pubkey, refundAddress, registeredAt }`.
6. **Pay** (`CheckoutPayStep`): QR of the Arkade address or of a BIP21 URI
   `bitcoin:?ark=<address>&amount=<BTC>` (`satsToBtc`, integer arithmetic), both built **only from
   the verified result** (re-derived address, verified amount), never from the server's raw values.
7. **Detection** is the watcher's job (`awaiting_payment → paid`, Task 2.7); the page polls the view
   and shows `settled` once the status moves.

**Reload mid-checkout** (Review Focus 1): the record in `pay:<id>` survives, so the page restores
the key, re-verifies the same contract and shows the same address. After the link is saved, the
non-secret part of the record is enough to verify again (the QR comes back; the receipt link does
not, it is the buyer's copy). Without any record (another browser), the page is the `foreign` stage:
no address is ever shown for a contract this browser did not register.

## Buyer key storage (`src/lib/checkout-key.ts`)

| Function                       | Does                                                                                       |
| ------------------------------ | ------------------------------------------------------------------------------------------ |
| `newBuyerKey()`                | random secp256k1 key, `{ privateKey, pubkey }` (compressed)                                |
| `readCheckoutKey(id)`          | the `pay:<id>` record; null when absent, malformed, or the private key is not the pubkey's |
| `writeCheckoutKey(id, r)`      | store the record; false when storage is unavailable                                        |
| `forgetCheckoutPrivateKey(id)` | keep the record, drop `privateKey` (receipt link saved)                                    |
| `receiptLink(origin, id, k)`   | `<origin>/receipt/<id>#k=<k>`                                                              |

Every storage access is wrapped in try/catch; the page treats unwritable storage as blocking.

## Server: register the buyer

`POST /api/pay/[id]/contract` (`src/app/api/pay/[id]/contract/route.ts`): `signedRoute`, signer
`body-pubkey`, body `{ pubkey, buyerRefundAddress }` (`registerBuyerSchema`), own pre-storage rate
limit bucket `checkout` (10/min per client IP, see [auth/flows.md](auth/flows.md)). Backend
`registerBuyer(paymentId, buyerPk, buyerRefundAddress, action)` (`mutations-checkout.ts`):

1. the payment must be `created` and not past `expiresAt`, and its stored `artifact` /
   `disputedArtifact` must equal the artifacts bundled in this app (409 otherwise: the browser
   derives with the bundled ones, so a payment pinned to another contract version cannot be
   checked out);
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
   request), `contractAddress`, `contractParams` (JSON text), `claimAt`, `arbitrateBy`. If another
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
`merchant { pubkey, displayName, payoutAction }`, `feeAddressAction` (the action frozen with the
payment), and `contract { params,
address, buyerPubkey, buyerRefundAddress, claimAt, arbitrateBy }` once registered (else null).

Never returned: the webhook URL or secret, `metadata`, the idempotency key, the artifacts.
`payoutAction` is published **only when its signed body is exactly `{ displayName, payoutAddress }`**
(`isPayoutOnlyAction`): settings saved before the payout/webhook split also carried `webhookUrl` in
the same signed body, and the signed bytes cannot be trimmed. Such a merchant gets `payoutAction:
null` (the checkout blocks with a `merchantScript` mismatch and registration answers 409) until it
saves its settings again.

## Resource → endpoint → backend

| Resource        | Hook (`src/hooks/checkout.ts`)    | Endpoint                                              | Backend                                                |
| --------------- | --------------------------------- | ----------------------------------------------------- | ------------------------------------------------------ |
| Checkout view   | `useCheckoutView`                 | `GET /api/pay/[id]` (public)                          | `getCheckoutView` (`query-checkout.ts`)                |
| Gateway config  | `useGatewayConfig`                | `GET /api/public/config` (public)                     | `getPublicConfig` (`query-settings.ts`)                |
| Operator info   | `useOperatorInfo`                 | operator `GET /v1/info` (from the browser)            | —                                                      |
| Register buyer  | `useRegisterBuyer` (`postSigned`) | `POST /api/pay/[id]/contract` (signed, `body-pubkey`) | `registerBuyer` (`mutations-checkout.ts`)              |
| Verify contract | `useContractVerification`         | none (in the browser)                                 | `verifyPaymentContract` (`src/lib/contract/verify.ts`) |

`GET /api/public/config` also publishes `timing: { disputeWindowSec, arbitrationSec,
renewalWindowSec }` (`gatewayTiming()` in `src/lib/config.ts`), which the browser checks the
contract's dates against.

## Entities

`Payment` (see [merchant.md](merchant.md#public-api-create-and-read-payments)) gains, at
registration: `status = awaiting_payment`, `buyerPubkey`, `buyerRefundAddress`, `buyerActionId` (FK
`SignedAction`, the buyer's signed registration: evidence of the key and refund address the buyer
chose), `contractAddress`, `contractParams`, `claimAt`, `arbitrateBy`.

## Environment

`NEXT_PUBLIC_ARK_OPERATOR_URL` is read by both the server and the buyer's browser (one source, so
both derive against the same operator). Being `NEXT_PUBLIC_`, it is **inlined into the client bundle
at build time**: changing it at runtime changes the server's value only, and the browser keeps the
old operator until the app is rebuilt (the checkout would then block every contract on `operator` /
`address`).
