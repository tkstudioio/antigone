# Domain `(checkout)` — Hosted pay page

The buyer's side of a payment (spec 7.3, 7.5). Public: no account, no session. The buyer has **one
address for the whole life of a payment: `/pay/<id>`**, the `checkoutUrl` a merchant got from
`POST /api/v1/payments` (or created in the dashboard). The page is built as **three moments, each
with one obvious thing to do**:

1. **Pay.** The order on top, one big **Pay {amount}** button; its click derives a key from a fresh
   **receipt code**, registers it (refunds go to that key's own wallet, or to the
   [address the buyer entered](#the-refund-address)), **verifies the contract the server built** and shows the payment QR (the
   request _with_ the amount), **Open in wallet** and a slim countdown.
2. **Paid.** When the status flips to `paid` the same paper becomes the receipt (the merchant, the lines, the
   total and the date), with **Save receipt** (PDF) in it and **Return to {merchant}** right under it.
3. **Receipt.** The same page afterwards, and what a returning buyer sees: the status on top,
   the receipt facts, and one plain choice while the payment is protected: **Report a problem**. A refund offer, the chat and the refund
   wallet appear only when they matter.

The receipt code carries the key: this browser keeps it in `pay:<id>`, and any other device opens
the page with the [receipt link](#the-receipt-link) of the PDF, or by typing it.

The rule: the browser never trusts the server for anything about funds (the code it runs is served by
the gateway, though: [trust limits](crypto.md#trust-limits)). A malicious server can
refuse service (404, 409, 503, a wrong contract), but any contract that would pay someone else,
another amount, under another arbiter or on another operator is **blocked**: no QR, no address.

<a id="the-links-pin"></a><a id="the-payment-link"></a>

**The payment link.** `checkoutUrl` is `<APP_URL>/pay/<id>#c=<pin>.<token>` (32 + 32 hex, `src/lib/link-pin.ts`). The
fragment never reaches a server by itself.

- The **pin** is the first 128 bits of the SHA-256 of the order (id, merchant key, amount, description, items,
  reference, return URLs). The page recomputes it from the view (`useLinkPin`), because everything else it checks
  is relative to the merchant and the amount the gateway shows. A payment priced in a currency is pinned by its
  currency and cents instead of its sats (`link-pin:v2`; sats payments keep `v1`), so the pin is the same before
  and after registration.
- The **token** is what lets its holder read the order: an HMAC of the id under a key the database does not have
  (`paymentAccessToken`, [data.md](data.md#sealed-payments)). The page sends it in `x-payment-access`, never in a
  URL.

The browser keeps both in its `pay:<id>` record (`savePaymentLink`) once the pin matched, so a reload without the
fragment works.

| Who asks for the order                                                                 | Gets                                                                                   |
| -------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `GET /api/pay/[id]` with the token                                                     | the full view (`limited: false`)                                                       |
| `POST /api/pay/[id]/read`, signed by the payment's buyer key (kept here or typed code) | the full view: a returning buyer, a second device                                      |
| `GET /api/pay/[id]` with the id alone                                                  | `limited: true`: id, status, amount, price, expiry, the merchant's name                |
| `POST /api/pay/[id]/contract` (register) without the token                             | 403: whoever registers may read the order from then on                                 |
| the refund offer                                                                       | the token (`GET …/refund-offer`) or the buyer's signature (`POST …/refund-offer/read`) |

| What this browser has                             | Page                                                                                                                         |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| a link whose pin matches                          | as usual                                                                                                                     |
| a link of another order (its own or the one kept) | stage `altered`: no registration, no QR, no Lightning. The actions on the money of a contract this browser kept stay         |
| no whole link, nobody registered                  | stage `incomplete`: ask the merchant for the full link. Cut, damaged, typed by hand or built from the id is the same         |
| no whole link, somebody registered                | the receipt code (`locked`): it opens the receipt and everything on it, but an unpaid payment stays `incomplete`, never a QR |

<a id="the-receipt-link"></a>

**The receipt link** is the payment link plus the receipt code: `…#c=<pin>.<token>&r=<code>` (the code without dashes,
check group included; `src/lib/receipt-link.ts`). It is the QR of the PDF and the target of its "Tap here": opening it
opens the receipt, with nothing to type.

- **Who has it controls the buyer's side of the payment**, refunds included, like who has the PDF. The page and the
  PDF say so. It is never the link the page or the merchant shares.
- The page takes the code out of the address as soon as it opens (`history.replaceState`), so an address copied later is
  the plain payment link. The code stays in memory like a typed one: a reload asks for it again, and opening the
  link again works. The browser may still list the opened link in its history.
- **It never leads to paying.** Somebody could start a payment and send you the link with _their_ code: you would
  pay and they would collect the refund. So on an unpaid payment its key counts as none (`keyFromLink`, stage `locked`):
  no QR; the code must be typed.
- The code form takes a pasted or scanned receipt link too (`parseReceiptInput`), and the bare code of older PDFs.

The payment link alone reads the order; it moves no money. The server has its own check, for every link: a row rewritten in the database is answered 409
([data.md](data.md#sealed-payments)), which is the `altered` stage too.

Saving the receipt code is the buyer's choice and responsibility: the page offers it and never makes
it a gate. There is no `/receipt/<id>` any more (404, no redirect: pre-alpha).

## Page

`src/app/(checkout)/layout.tsx` is a public, single-column layout (`src/proxy.ts` does not gate
`/pay/*`).

| Route       | Page                | Component                                                                                       |
| ----------- | ------------------- | ----------------------------------------------------------------------------------------------- |
| `/pay/[id]` | `pay/[id]/page.tsx` | `PaymentPage` (`src/components/payment-page.tsx`) behind `Suspense` (`use(params)`), whole life |

The layout shows only the centred Antigone Pay logo. The whole page is **one paper receipt** from the
start: before the payment `PaymentPage` renders `CheckoutTicket` (the merchant's identicon over the edge, then
the printed order: merchant, description, the line items when the merchant listed them, TOTAL; neutral until the
contract is verified, then a small "Checked on this device" mark, never a warning-coloured "not verified") and,
past the perforation, **one stage** computed by `payPageStage` (`src/lib/pay-page-stage.ts`, pure and tested)
and rendered with `match()`. `loading` and `error` have no order to print. A payment wallet with money in it,
the underpaid sections and the receipt code card sit under the paper. From the `manage` stage on,
`ReceiptTicket` takes its place with the same printed part (`PrintedOrder`). The page has one 1-second clock (`nowMs`), shared by
the stage, the `ExpiryBar` and the receipt's deadlines.

Components: `checkout-ticket.tsx`, `printed-order.tsx` (the printed part shared with the receipt), `checkout-pay-step.tsx` (QR, Open in wallet, copy rows),
`expiry-bar.tsx`, `checkout-stage-notices.tsx` (every non-happy stage, each with a next action),
`receipt-ticket.tsx` (the paper receipt, on `common/ticket.tsx`), `receipt-presentation.ts`
(pure copy and date helpers, unit-tested: `receiptHeroText`, `timeLeftLabel`, `canActOnOrder`), `common/payment-amount.tsx` and `amount-unit-switch.tsx` ([priced payments](#priced-payments)),
`receipt-code-card.tsx` ("Keep your receipt", outside the paper receipt), `receipt-release-card.tsx`
(`ReceiptOrderSection`: the footer of the paper receipt, download and report; `ReceiptReleaseCard`: coin trouble
and "Advanced", under it), `receipt-dispute-dialog.tsx`, `receipt-refund-offer-card.tsx`,
`receipt-refund-wallet-card.tsx`, `download-receipt-button.tsx`, `lightning-panel.tsx` (the Arkade |
Lightning switch and the Lightning steps), `lightning-send.tsx` (Send to Lightning), `fallback-now-button.tsx` (Get my refund now).

| Stage             | When                                                                                                                                                                                                                                   | Shows                                                                                                                                                                                                                                                                                                                                                            |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `altered`         | the link's pin is another order's, or the gateway refuses the record (409) ([above](#the-links-pin))                                                                                                                                   | "Don't pay: this is not the order your link was made for"; open the full link again, or ask the merchant for a new one. The order is not shown                                                                                                                                                                                                                   |
| `incomplete`      | no whole link here, and nobody registered or the payment is still to be paid ([above](#the-payment-link))                                                                                                                              | "This link is incomplete": nothing can be paid here, ask the merchant for the full link                                                                                                                                                                                                                                                                          |
| `swapped`         | this browser kept a verified contract and the gateway shows another one, or none (`isSwapped`)                                                                                                                                         | "Don't pay: these are not the payment details you started with", and the actions on the money in the **kept** contract                                                                                                                                                                                                                                           |
| `already-paid`    | verified, `awaiting_payment` or `expired` without a coin, but a funded coin was at the scripts and moved on (`everFunded`)                                                                                                             | "This payment was already paid", do not pay again; the refund wallet and "Keep your receipt"                                                                                                                                                                                                                                                                     |
| `arriving`        | verified, reported unpaid, and this browser has seen the whole amount at the open script for less than 5 minutes                                                                                                                       | "{amount} received, confirming…"; the same sections as `underpaid`                                                                                                                                                                                                                                                                                               |
| `loading`         | view, config, operator info, the unlocked key or the local record not loaded yet                                                                                                                                                       | skeleton                                                                                                                                                                                                                                                                                                                                                         |
| `error`           | 404 ("Payment not found"), another failure to load the view ("could not load"), or the config / operator info failed                                                                                                                   | plain error with a next action: reload for a failed load, a new link from the merchant for a missing payment                                                                                                                                                                                                                                                     |
| `arbiter`         | the arbiter key differs from this browser's pin (or none can be trusted)                                                                                                                                                               | one plain headline, "Don't pay — this payment didn't pass our safety check"; the pinned and reported keys are folded under "Technical details"                                                                                                                                                                                                                   |
| `expired`         | no contract and status `expired` or past `expiresAt` (this browser's clock); with a contract, only once it is verified with this browser's key (no key here: `locked`) and status `expired` without a coin, or unpaid past `expiresAt` | "This payment link has expired", ask the merchant for a new link                                                                                                                                                                                                                                                                                                 |
| `storage`         | no contract yet and `localStorage` not writable (private mode)                                                                                                                                                                         | "Open this link in a regular window" and **Reload**; nothing is registered                                                                                                                                                                                                                                                                                       |
| `start`           | no contract, link not expired (status `created`)                                                                                                                                                                                       | one big **Pay {amount}** button and "You will have N minutes to pay" (`payWindowSec`)                                                                                                                                                                                                                                                                            |
| `registering`     | the customer clicked **Pay {amount}**, no contract yet                                                                                                                                                                                 | "Preparing your payment…" while `useStartPayment` registers                                                                                                                                                                                                                                                                                                      |
| `register-failed` | the registration failed (`final`: refused with 409)                                                                                                                                                                                    | **Try again** (same key); `final`: "This payment link is no longer valid", ask the merchant for a new one                                                                                                                                                                                                                                                        |
| `locked`          | a contract exists (or, with the limited view, the payment moved on from `created`) but this browser holds no key of it                                                                                                                 | `CheckoutLocked` + `ReceiptCodeForm`: unpaid, "started on another device" (type the code to continue, or ask for a new link); after payment, "Enter your receipt code"                                                                                                                                                                                           |
| `wrong-key`       | a typed code that is not this payment's                                                                                                                                                                                                | "That code belongs to a different payment" and the code form again                                                                                                                                                                                                                                                                                               |
| `verifying`       | `verifyPaymentContract` running                                                                                                                                                                                                        | "Checking this payment is safe…"                                                                                                                                                                                                                                                                                                                                 |
| `blocked`         | verification returned mismatches; or a priced payment's rate does not verify (`checkRate`, [contract.md](contract.md#rate-check)) where the page would otherwise be `pay` or `lightning-late`                                          | the same plain headline as `arbiter`; the mismatch list (`MISMATCH_LABELS`) is folded under "Technical details". For the rate, the payment wallet and "Keep your receipt" stay below ([Lightning](checkout/lightning.md#bad-rate))                                                                                                                               |
| `unverifiable`    | verification threw or returned no verdict                                                                                                                                                                                              | the same headline with **Try again** (reload); nothing is shown to pay                                                                                                                                                                                                                                                                                           |
| `pay`             | verified, status `awaiting_payment`, not past `expiresAt`, registered at most a pay window (and 10 minutes) ago by this browser's record, and the last read of the coins succeeded and found none, ever                                | `ExpiryBar` + `CheckoutPayStep` (QR of the request with the amount, **Open in wallet**, copy rows, one "Protected until … · service fee included" line with the details folded) and a one-line receipt note; no receipt code card. With Lightning enabled, an "Arkade" \| "Lightning" switch above the pay step ([checkout/lightning.md](checkout/lightning.md)) |
| `pay-blocked`     | `pay` with no local record and a stale `claimAt` ([below](#pay-from-another-device))                                                                                                                                                   | the plain safety-check headline with the `claimAt` mismatch folded                                                                                                                                                                                                                                                                                               |
| `lightning-late`  | verified, unpaid and past the window (or `expired` without a coin) while a Lightning payment is, or may be, under way or its sats wait in the payment wallet                                                                           | "The time to pay has ended" + the Lightning panel and "Keep your receipt"; no Arkade QR, no new invoice ([checkout/lightning.md](checkout/lightning.md))                                                                                                                                                                                                         |
| `unconfirmed`     | verified, `awaiting_payment` or `expired`, and the whole amount is there: not counted yet by the gateway (about to expire, a token attached), or found by **this browser** at the open script while the gateway says unpaid            | "{amount} arrived, but we can't confirm it yet", do not pay again; the same sections as `underpaid`                                                                                                                                                                                                                                                              |
| `underpaid`       | verified, `awaiting_payment` or `expired` with a `paidAmount` (a coin short of the amount, flag `underpaid`)                                                                                                                           | "We received X of Y", do not send the difference, contact the merchant; **no QR**; the refund and coin sections and "Keep your receipt" below it                                                                                                                                                                                                                 |
| `unconfirmed`     | verified, `awaiting_payment` or `expired` with a `paidAmount` of at least the amount: the whole amount arrived but does not count as paid, or not yet ([lifecycle.md](lifecycle.md#sound-coins))                                       | "{amount} arrived, but we can't confirm it yet", do not pay again, contact the merchant if nothing changes; **no QR**; the same sections as `underpaid` below it                                                                                                                                                                                                 |
| `stranded`        | verified, reported unpaid, and the only funded coin this browser finds was put on-chain                                                                                                                                                | what happened, who can move the money, "Do not pay again"; the refund wallet and "Keep your receipt"; no QR                                                                                                                                                                                                                                                      |
| `manage`          | verified, a coin exists or the payment moved on (`paid`, `released`, `refunded`, `disputed`, `resolved`)                                                                                                                               | the paper receipt, with **Save receipt** in it, then **Return to <merchant>** (`successUrl?payment_id=`), then the sections of [After payment](#after-payment)                                                                                                                                                                                                   |

"Back to <merchant>" (`cancelUrl`, when the payment has one) shows below the `start`, `registering`, `pay`,
`expired` and unpaid `locked` stages; "Return to <merchant>" sits under the paper receipt and needs a
`successUrl`. Fail closed: a non-finite `expiresAt` or clock counts as expired. A stored code that
cannot be built into the card makes `pay` the safety-check headline (its folded details say the
saved receipt code could not be read, so no payment details are shown): no QR.

<a id="priced-payments"></a>

**A payment priced in a currency** (`price`; [the rate end to end](checkout/rates.md), [the rate check](contract.md#rate-check)). `amount` stays sats and the line items are in
cents; `amountText` / `lineText` (`src/lib/amount-unit.ts`) are the one place that chooses what is printed, and a
priced line is never printed as sats.

| Where                       | Shows                                                                                                                                                                                                                                                                 |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `start`                     | total and lines in the currency, **Pay €50.00**, "About 111,000 sats" (today's rate to three significant digits; no line without a recent verified rate)                                                                                                              |
| `register-failed`           | a 503 of the rate: "The exchange rate is not available right now." with **Try again** (the link is not final); a price today's rate cannot pay (409): the server's sentence                                                                                           |
| `pay` and the unpaid stages | the total in the currency, the verified contract's exact sats under it ("In bitcoin"). QR, copied values and Lightning are sats                                                                                                                                       |
| receipt                     | total and lines in the unit of the **€ \| sats** switch (kept in `localStorage`, default the currency); under the total the sats (in sats view: the price), `1 BTC = €45,141.02` and when it was fixed. In sats the total is exact and each line is "about" its share |
| rate bad with money there   | everything in sats, no switch, "We could not verify the exchange rate of this payment"; every action stays                                                                                                                                                            |
| PDF                         | the fiat total, the sats, the rate and its time; with a bad rate, sats and "Exchange rate: Could not be verified"                                                                                                                                                     |

Refunded, offered and coin amounts are always sats. A refund's per-item marks and an offer's item list are cents
on a priced payment: they are drawn only with a good rate, and only when their total at that rate
(`refundBreakdown`) is the sats that come back; otherwise sats alone. The estimate comes from
`GET /api/public/rates`, asked every 30 s only in `start`, verified here (`useCurrentRate`, `src/hooks/rates.ts`);
it never decides the sats to pay.

**Copy rule:** the page speaks plainly. No "Sign and …" labels, and no gateway, contract, arbiter,
coin, batch, operator, release, settle, renew, BIP21 or dispute window in the visible text (they
become "Antigone Pay", "held safely", "independent reviewer", "protected until
{date}", "report a problem", "service fee"). Every error stage ends in a next action (reload, or ask
the merchant for a new link).

## Flow

1. **Load** (`src/hooks/checkout.ts`): `useCheckoutView` (`GET /api/pay/[id]`, polled every 10 s
   while `awaiting_payment`, or `expired` with a contract: a late payment is accepted), `useGatewayConfig` (`GET /api/public/config`; the arbiter key is
   pinned TOFU **in the query function, before it is used for anything**, `trustedArbiter` is null
   on a mismatch), `useOperatorInfo` (`getOperatorInfo()` called **from the browser straight to the
   operator**, never through the gateway), `useCheckoutKeys` (the `pay:<id>` attempts) and
   `useReceiptUnlock` (the key in use, [below](#after-payment)).
2. **Register on "Pay {amount}"** (`useStartPayment` → `useRegisterBuyer`): only from the `start` stage
   (status `created`, no contract, link not expired, storage writable) once the operator info is
   loaded, and only on the click: a link scanner that opens the page registers nothing. The click
   starts the pay window (`PAY_WINDOW_MINUTES`, default 10: `registerBuyer` moves `expiresAt`). A
   single-flight guard per payment id stops double clicks and StrictMode re-mounts from registering
   twice at once; after a reload the page shows `start` again and the click reuses the pending key. **One attempt per browser:** if
   `pay:<id>` already holds an attempt that still has its code (`pendingAttempt`), the page never
   draws a new code; it retries with the **same key** (a new signed request, same pubkey).
   Otherwise a fresh receipt code is drawn (`newReceiptCode`, 128 random bits; the key derives from
   it and the payment id with HKDF, `receiptKeyFromCode`) and the attempt `{ pubkey, code, kind:
"code", refundAddress, registeredAt }` is **appended to `pay:<id>` before anything is sent**,
   then `postSigned("/pay/<id>/contract", { pubkey, buyerRefundAddress })` is signed with that key
   (`buyerRefundAddress` is the address the buyer entered, else the derived wallet address,
   `walletAddressForKey`; the server takes any address on the operator). A pending attempt is reused only
   with the same refund destination: a changed one draws a new code, so each key signs for one address. A retry first reads the
   view fresh (`retryAction`): the view's contract names one of this browser's keys, so the earlier
   request committed and the mutation resolves (`resolve`); the view has no contract, so the attempt
   was never accepted and only its `registeredAt` is refreshed (`touchAttempt`, so the `claimAt`
   check uses the retry's time) before sending (`touch`); anything else sends as is (`post`). If the
   request fails but the refetched view names one of this browser's keys, the registration is ours.
   Other failures give `register-failed` and **Try again** (`retry()`).
3. **Verify** (`useContractVerification` → `verifyPaymentContract`, see
   [contract.md](contract.md#how-the-buyers-browser-verifies-a-contract)): only for a contract whose
   `buyerPubkey` is the key in use, against **the values that very attempt sent**
   (`findCheckoutKey`), so a retry can never leave the contract blocked on `claimAt` or
   `buyerRefundScript`. For a code key whose buyer entered no address it also passes `refundToBuyerKey`: the contract's refund
   script must be the buyer key's own wallet address (`refundsToBuyerKey`), or the contract is
   blocked. The view's `contractVersion` picks the artifacts from the app's own registry (an
   unknown version is a mismatch). Any mismatch is the `blocked` stage.
4. **Pay** (`pay` stage): while the payment is unpaid, verified and not expired, the page shows the
   QR of the **payment request** `bitcoin:?ark=<address>&amount=<BTC>` (`satsToBtc`, integer
   arithmetic) **by default**, built **only from the verified result** (re-derived address, verified
   amount), never from the server's raw values. **Open in wallet** is a link with the same URI (for
   phones); "Payment request" and "Address" each have a copy button; "Show the address only" is a
   small secondary toggle that swaps the QR for the bare address. One line, "Protected until {date}
   · service fee included", opens the details (the merchant receives, the service fee, the date
   until which a problem can be reported, the refund address). Above it the **expiry bar**
   (`ExpiryBar`, `expiryProgress`): a slim bar and a quiet countdown, remaining = `expiresAt − now`
   (this browser's clock), total = `timing.payWindowSec` from `GET /api/public/config`; it turns
   warning-coloured only in the last minute. At 0 the stage becomes `expired` and the QR goes. The
   countdown is advisory: `expiresAt` is the server's word, and a lie only misstates the time left,
   it cannot move funds; a late coin is still detected and the page moves to paid.
   With `NEXT_PUBLIC_LIGHTNING_ENABLED` the step has an "Arkade" | "Lightning" switch: **Pay with
   Lightning** swaps in the buyer's browser into the receipt key's wallet and forwards to the verified
   address ([checkout/lightning.md](checkout/lightning.md)).
5. **Receipt code** while paying: only a one-line note ("Your receipt code is saved in this browser.
   You can download your receipt right after you pay."), so it never competes with the countdown. The
   code `XXXX-…-XXXX-CCCC` (`formatReceiptCode`: 8 groups of the 128-bit code, then a 16-bit check
   group, in 4-character groups that only wrap after a dash) is never shown on the page: at the
   paid moment the paper receipt offers **Save receipt** (`SaveReceiptButton`, `saveFile`: the share sheet with the PDF on a
   phone or tablet that can share files, a download elsewhere or when sharing fails) and says that it is needed to
   collect a refund and that anyone who has it can collect it too. The `underpaid` and Lightning stages have a "Keep your receipt" card (`ReceiptCodeCard`) with the
   PDF and **Copy receipt code**. The PDF is built in the browser (`receiptCodeCardData`, `buildReceiptPdf`,
   `src/lib/receipt-pdf.ts`: payment, merchant, amount, the code, the [receipt link](#the-receipt-link) as a QR and a tappable line, and the plain page address
   `/pay/<id>` to type by hand; nothing is uploaded; text is WinAnsi-safe, `winAnsiSafe`, so
   Latin-1 names such as "Caffè" print as they are and anything else becomes "?"; the card data is
   memoised as it re-verifies the payout signature). The code comes from this browser's `pay:<id>`
   record **or from the code the buyer typed on this device** (`useReceiptUnlock().typedCode`, held in
   memory only), so a buyer who opened the receipt on another device can download it too. It is never
   a gate: no Continue, nothing to retype. The code is the buyer's only copy of the key and of the
   refunds, so the block says so in one sentence; whether to save it is the buyer's call.
6. **Detection** is the watcher's job (`awaiting_payment → paid`, [lifecycle.md](lifecycle.md)): the
   tick, or `GET`/`POST /api/pay/[id]/sync` for this payment now. While the status is
   `awaiting_payment`, or `expired` with a contract (the contract ignores the pay window, so a
   late payment is accepted), `useCheckoutView` polls every 10 s and `POST`s `/sync` before each
   refetch (errors, e.g. the 429 of the per-IP limit, are ignored), so the page moves to `manage`
   without waiting for the tick. An `expired` view without a contract is not polled.

**Reload mid-checkout:** the attempts in `pay:<id>` survive, including the code, so the page restores
the key, re-verifies the same contract and shows the same QR and code. Without any record (another
browser), a registered unpaid payment is the `locked` stage: no address is ever shown for a contract
this browser did not register unless the buyer types the receipt code, which unlocks it.

<a id="the-refund-address"></a>

### The refund address

Under **Pay {amount}**, folded: "Send refunds to my wallet (optional)" (`CheckoutRefundField`, `useRefundField`,
`src/lib/refund-destination.ts`). The address is part of the contract, so it is chosen before the click and never
changes after it.

| Entered                                          | Refunds                                                                                 |
| ------------------------------------------------ | --------------------------------------------------------------------------------------- |
| nothing                                          | to the receipt key's own wallet, as before                                              |
| an Arkade address on this operator               | straight to it, with the page closed and no receipt                                     |
| a Lightning address that publishes an Arkade one | the same; the page shows the address found                                              |
| any other Lightning address                      | to the receipt key's wallet; the address is filled in under **Send to Lightning** there |
| anything else                                    | an error, and **Pay** waits until it is corrected or cleared                            |

- **What goes there**: everything the contract gives the buyer (refunds, bounces, surplus, verdicts, fallback).
  The receipt code is still needed to report a problem, accept a partial refund or release.
- **The lookup** (`lookUpArkadeAddress`, only with `NEXT_PUBLIC_LIGHTNING_ENABLED`) goes from the browser to the
  address's domain: the pay request must list the `arkade` payment option, then the callback is asked with
  `paymentOption=arkade` and the smallest amount, so the price is not disclosed. An answer with `verify` is an
  address made for that request and watched for a limited time: not used, as a refund may come weeks later. Any
  failure, CORS included, or 5 seconds without an answer counts as "no Arkade address".
- **Kept** in the attempt of `pay:<id>`: `refundTo: "external"` beside `refundAddress`, or `refundLightning`,
  which the gateway never sees.
- **On another device** the receipt code says nothing about the address. The view carries the buyer's signed
  registration (`contract.registration`); `signedRefundAddress` takes the address from it only if the receipt key
  signed it for this payment on this gateway. Without it an address other than the key's own blocks the receipt.
- **Limits**: a wrong but valid address loses the refund. The gateway and the merchant see the address, and a
  reused one links the buyer's purchases. An exchange's deposit address may refuse the sats or change.

### Pay from another device

Start from the whole link. With it, typing the receipt code on another device unlocks the page
(`useReceiptUnlock`, source `code`), and since that browser has no checkout record `claimAt` is only the
gateway's word (the `pay-blocked` check in `payPageStage`). The QR is shown only when `claimAt −
disputeWindowSec ≥ now − payWindowSec − CLAIM_AT_TOLERANCE_SEC` (this browser's clock; `payWindowSec` from
`GET /api/public/config`): an unpaid contract was registered within the pay window, so an older start means a
dispute window shorter than published. Without the link, the code opens the payment but the stage is
`incomplete`: nothing there says which order it must be. Signing paths on an existing coin (release, dispute,
renew, refund offer) need no link.

**If the stored payment was changed or deleted**, a second device that has only the receipt code can do nothing:
the key is there, the contract is not. The browser that paid keeps its own copy of the contract, and the
receipt PDF prints one ("Without the gateway").

## After payment

Once a coin exists (stage `manage`, or the sections under `underpaid`) the same page is the buyer's
**receipt**. The key comes from `useReceiptUnlock` (`src/hooks/checkout.ts`), held in React state only
(never storage, a URL or a log): (1) a `pay:<id>` record of this browser that still holds a code or
private key, no prompt; (2) the code of the [receipt link](#the-receipt-link) that opened the page, or a receipt code typed, pasted or scanned (QR, only where
`BarcodeDetector` exists) in `ReceiptCodeForm` ("Open receipt"). Without a key the stage is
`locked`: the summary and the code field. The form checks the format and the check group
(`parseReceiptCode`): a mistyped code is reported as "Check the code for a typo" and never stored; the
16-bit check catches all but about 1 in 65,536 wrong codes, so a mistyped code that passes it simply
derives another key, which the page refuses (`wrong-key`: "That code belongs to a different
payment"). Which key wins when several exist: `pickReceiptKey` (the one that matches the contract's
`buyerPubkey`, local record first, so a stale local attempt never blocks a typed code). Records from
before receipt codes (a stored private key) still unlock; legacy `#k=<key>` links are gone with
`/receipt/<id>`.

**The receipt, top to bottom** (`ReceiptTicket`, `ReceiptBody` in `payment-page.tsx`, then `ReceiptCheckedNote`):

1. **Refund offer**, when present, is the top card.
2. **The paper receipt** (`ReceiptTicket`, one till receipt with perforated parts and a torn edge):
   - The merchant's identicon over the edge, as before the payment.
   - _Status_ (`receiptHeroText`, `src/components/receipt-presentation.ts`), **not drawn while `paid`**: a title,
     one plain sentence and a relative hint. `released` "Completed, {merchant} has been paid"; `disputed`
     "Under review, an independent reviewer decides by {date}"; `refunded` "{amount} is back with you";
     `resolved` the outcome with the refunded amount. What the buyer just did gets an **inline confirmation**
     here in every status ("You reported a problem. …"), read from the page's mutations
     (`useBuyerActionNotice`), in addition to the toast.
   - _The printed part_ (monospace): merchant, what and the date (the registration time, from this
     browser's record or `claimAt − disputeWindowSec`); the line items when the payment has them
     (`PaymentItemsList`; once refunded each refunded line is marked, "Refunded" or the sats, only
     through `refundBreakdown` against `refundedAmount`); **TOTAL** and, small under it, what was refunded
     and the reference. The service fee and the payment id are not printed: the fee stays in the pay step's
     folded details, the id in the page address and in the PDF.
   - _Footer_ (`ReceiptOrderSection`): **Save receipt** (the main button, only when this device holds the
     code), then, while this browser finds the coin and the payment is protected (`canActOnOrder`),
     **Report a problem** (negative link). Under the first, why to keep the receipt (it collects the refunds, or
     only reports problems and accepts partial refunds when they go to the buyer's own address); under the
     second, until when a problem can be reported and what happens after.
3. **Return to {merchant}** (`successUrl?payment_id=`, when set).
4. **The chat** (`DisputeChatThread`), once a problem is reported.
5. **Trouble with the coin and Advanced** (`ReceiptReleaseCard`), only when there is something to say.
6. **Refund wallet** (`ReceiptRefundWalletCard`), only when its balance is above 0 or the payment is
   `refunded`, `resolved` or `disputed` (and a failed load only then), or this browser stored a
   Lightning send of it ([checkout/lightning.md](checkout/lightning.md#send-to-lightning-refund-wallet)):
   the card is not drawn at a zero balance on a happy payment.
7. **Lock this receipt**, only for a receipt opened with a code, typed or in a link: a labelled secondary action
   with its explanation (it forgets the typed code on this device; the local record stays).
8. **Checked on this device** (`ReceiptCheckedNote`), the last line of the page, outside the paper and
   folded: when this browser has the checkout record for the key (`pay:<id>`), the terms were checked
   against the refund address and time it saved; otherwise against the key and the buyer's signed registration,
   and the protection date (without that registration, the refund address too) is said to be as Antigone Pay reports it. Pin mismatch, mismatches or no
   verdict block the whole receipt. Nothing is signed for an unverified contract.

- **Read-only** without a key: merchant, description, amount, status, an underpaid note. A key whose
  pubkey is not the contract's `buyerPubkey` is refused.
- **Report a problem is shown** while this browser finds a funded coin at the **verified open script**
  and the protection period runs (`canActOnOrder`: the coin, the verified `claimAt`, this browser's
  clock). The status the gateway reports never decides: one that says "released" or "unpaid" with the
  coin still there hides nothing (the page adds "{amount} is still held for you", `coinContradicts`,
  and no QR is shown). It is therefore also there for an underpaid coin, which the
  contract lets the buyer dispute (there, and under every stage without the paper receipt, it sits in
  `ReceiptReleaseCard`, `reportHere`). A coin found at the **disputed** script reads "Under review"
  (`shownStatus`). A view that was loaded once stays when a later refresh fails, so a gateway that goes
  silent does not take the page away.
- **The contract kept here wins** (`receiptContract`, `src/lib/receipt-contract.ts`). Once this browser
  verified the contract, its copy in `pay:<id>` is never replaced, its attempt is never registered again
  nor its time rewritten (`retryAction` `refuse`), and the search for the money and the buyer's actions
  run on it. A second valid contract for the same key is `swapped`: no QR. The actions also show, when
  there is money in it, under the stages that show an error (failed check, changed reviewer key, payment
  not found). A page opened with a typed code has no such copy and only the freshness rule above.
- **Money put on-chain** (`strandedOf`: a funded coin unrolled before anything moved it, read by this browser from
  the operator, not from the gateway's flag): the operator refuses every spend of it, so no action is offered
  on it. The receipt says that only the buyer and the merchant can move it, together, and to keep the receipt code; when
  no other coin is left the status on top says so too instead of a date or a reviewer, and a pending refund
  offer is hidden. A payment the gateway reports unpaid shows this in place of "arrived, wait" and "already paid"
  (stage `stranded`). The chat of a reported problem stays.
- **The coin** (`useReceiptCoin` → `receiptCoins`, `src/lib/contract/coins.ts`): the unspent coins
  at the **verified** open script, read from the operator's indexer; the one acted on is the
  watcher's `coinOutpoint` when it is a funded one of them, else the watcher's own choice (`defaultCoin`); none → "We
  can't check this payment right now" with **Check again**; several → "You paid more than once" (amounts
  only, ask the merchant to refund the extra payments before the protection date; after it they are
  claimed with this one).
- **No early release.** The page does not offer the contract's `release`: a payment nobody reports is paid to
  the merchant by `claim` after `claimAt`. The contract still has the function and `submitRelease`
  (`spend.ts`) still builds it ([contract.md](contract.md#spend-builders)); the mobile app and the e2e script use it. On a
  legacy contract version whose buyer already stored a signed release, the receipt says "You closed this
  order. {merchant} collects the payment when they confirm too." and the merchant can still co-sign it
  ([merchant.md](merchant.md#payments-dashboard)); a renewal drops it and the buyer cannot sign again.
- **Advanced** (collapsed, and drawn only when something is actually available): "Pay the merchant
  now" (`ClaimNowButton`, the keyless `useClaimCoin`) once `claimAt` has passed with the coin still in
  the open contract, **Get my refund now** (`FallbackNowButton`, the keyless `useFallbackCoin`) once
  `arbitrateBy` has passed with a coin at the derived disputed script (nobody decided: the money comes
  back minus the service fee, whether or not the tick runs),
  and a refresh of the payment (`RenewNowButton`, the keyless `useRenewCoin`) once its renewal
  window is open. System upkeep never sits in the main view: the renewal job and the tick do both
  anyway. Dispute path overview: [contract/dispute.md](contract/dispute.md).
- **Partial refund offered by the merchant** (`ReceiptRefundOfferCard`, `useRefundOffer`, `useOfferCoin`,
  `useAcceptPartialRefund`): when the view's `refundOffer` is set (status `paid` or `disputed`) and the
  contract is verified, the card shows the split as simple numbers (and, when the merchant's item
  breakdown adds up to exactly the sats this browser's own build pays back, "{merchant} says it is
  for:" with those lines; otherwise the amounts alone) ("{amount} back to you",
  "{merchant} keeps …", the service fee) from the **exact outputs** of the refund this browser builds
  itself (`buildSpend("partialRefund")` from the verified parameters, the offer's `merchantShare` and
  the coin read from the operator's indexer by `coinOutpoint`, at the open or the disputed script).
  **Accept refund** opens a confirmation; on confirm the coin is re-read, the build must equal the
  reviewed outputs, and `cosignPartialRefund` requires the merchant's transaction and checkpoints to
  have this build's txids and the merchant's signature, signs its own build with the buyer key,
  submits and finalizes (one round, the merchant signed first,
  [merchant.md](merchant.md#partial-refund)); then `POST /api/pay/<id>/sync`. The card says what
  happens if the buyer does nothing (the offer stays open, the payment stays protected; under
  review, the reviewer still decides). A mismatch is shown (`ReleaseMismatchError`: "does not match
  what is shown"; `ReleaseStaleCoinError`: "needs to send the offer again"); nothing is signed. After a
  problem report the same offer settles it without the reviewer. Once settled, the receipt shows what
  went back to the buyer (`refundedAmount`).
- **Refund wallet** (`ReceiptRefundWalletCard`, `useRefundWallet`, [wallet.md](wallet.md#refund-wallet-on-the-pay-page-buyer)): shown only for a verified contract, and only when it holds money, a refund is expected there or this browser stored a Lightning send; **Send to my wallet** and **Refresh now** for coins close to expiry.
- **Report a problem** (`ReceiptDisputeDialog`, `useOpenDispute`): offered while a funded coin is at the
  open script, the contract is verified, the key is the buyer's and this browser's clock is before
  `claimAt` (whatever status the gateway reports). The dialog says in one sentence that it cannot be undone (the whole payment is put on
  hold and nobody can touch it until the independent reviewer decides; if nobody decides in time it
  comes back minus the service fee), shows the one output ("Put on hold for review") and takes a
  reason (1..2,000 characters). The browser re-reads the coin by outpoint (`readContractCoin`, must
  be at the open script), builds `buildSpend("dispute")` from the verified params and the
  `disputeScript` it **derived itself** (`verified.derived`, never the server's), and
  `submitDispute` (`.send()` on a client with the buyer key; the leaf needs buyer and operator)
  submits it. Only then is the reason posted (below). If the operator accepted but the post failed,
  `DisputeReasonNotSentError` carries the txid: the dialog says the report is in and retries only the
  message ("Send the message again"); after a reload the same is offered as **Tell the reviewer what
  happened** while the coin is on hold and the gateway has no message. The status moves only when the watcher sees the transaction
  (`paid` → `disputed`, `payment.disputed` webhook); the hook asks `/sync` to read it now. Once the
  reason is stored the view's `disputeOpened` is true, the receipt reads "Under review" and the chat is
  the first thing under it.

**`POST /api/pay/[id]/dispute`** (`src/app/api/pay/[id]/dispute/route.ts`): `signedRoute`, signer
`payment-buyer`, body `{ reason, txid }` (`disputeSchema`: reason trimmed, 1..2,000 characters;
txid 64 hex), `maxBytes` 16 KiB, own rate-limit bucket `dispute` (10/min per IP). The `SignedAction`
keeps its body (reason and txid are the buyer's signed evidence). `storeDispute`
(`mutations-dispute.ts`) is a compare-and-set `updateMany where { id, disputeActionId: null,
status in (paid, disputed) or an unpaid payment with a coin, claimAt > now }` setting `disputeReason` and `disputeActionId`: only the
first reason is kept, and the status is never changed here. The admin's dispute detail shows it
([admin.md](admin.md)). The server does not check that `txid` exists: the reason is only a note,
the funds moved (or not) on the operator.

| Status | When                                                                                          |
| ------ | --------------------------------------------------------------------------------------------- |
| 200    | Stored (`{ ok: true }`)                                                                       |
| 400    | Body is not JSON                                                                              |
| 401    | Not signed by the payment's buyer key (or headers, freshness)                                 |
| 404    | Unknown payment                                                                               |
| 409    | No buyer; settled, or unpaid without a coin; after `claimAt`; a reason already stored; replay |
| 413    | Body over 16 KiB                                                                              |
| 422    | Body schema                                                                                   |
| 429    | Rate limit                                                                                    |

**`GET /api/pay/[id]/refund-offer`** (`src/app/api/pay/[id]/refund-offer/route.ts`, public): the merchant's stored
partial refund (60/min per IP, `no-store`) while the payment is `paid` or `disputed`, `{ merchantShare, psbt, checkpoints }` (the merchant's
signatures only, useless without the buyer's), `getPublicRefundOffer`; 404 when there is none. Nothing in it is
trusted: the page rebuilds the spend.

**`POST /api/pay/[id]/release`** (legacy relay, no longer called by the pay page, `src/app/api/pay/[id]/release/route.ts`; only for payments on a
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
most `MAX_CHECKOUT_ATTEMPTS` (5). New records have **one** attempt per browser (the page never draws
a second code); older records with several attempts keep working. A record holds `pubkey`,
`refundAddress`, `registeredAt`, `kind: "code"` for a code-born attempt (also inferred for older code
records; absent on legacy ones) and the 32-hex `code` (or, legacy, a `privateKey`). **The code
stays in the record:** there is no "saved" confirmation to drop it on, so it rests in this browser's
`localStorage` and the buyer can act from this device without having saved it. Records written
before this design may already have lost their code (it was dropped when the buyer confirmed saving
it): they are read as before, the key then comes from the typed code. A record also gets `contract`, the backup below, once the contract verified. The code module is
`src/lib/receipt-code.ts` (`newReceiptCode`, `formatReceiptCode`, `parseReceiptCode`,
`receiptKeyFromCode`, `codeGroup`).

| Function                                           | Does                                                                                     |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `newBuyerKey()`                                    | random secp256k1 key, `{ privateKey, pubkey }` (legacy attempts only)                    |
| `addCheckoutAttempt(id, r)`                        | append an attempt; false when storage is unavailable                                     |
| `readCheckoutKeys(id)`                             | the valid attempts (an entry whose private key is not its pubkey's is ignored)           |
| `findCheckoutKey(records, pubkey)`                 | the attempt that used `pubkey`, or null                                                  |
| `pendingAttempt(records)`                          | the newest attempt that still holds a `code` or `privateKey`: the key a retry signs with |
| `touchAttempt(id, pubkey, at)`                     | set that attempt's `registeredAt` (an attempt the server never accepted, before a retry) |
| `retryAction(view, records)`                       | `resolve` / `touch` / `post`: what a retry does from the freshly fetched view            |
| `recordPrivateKey(record, id)`                     | the attempt's key: stored (legacy), derived from its `code`, or null                     |
| `pickReceiptKey({ … })`                            | which key the page uses: local record or typed code                                      |
| `savePaymentLink(id, link)`, `readPaymentLink(id)` | the link's pin and token beside the keys; the pin is written once                        |
| `isStorageWritable()`                              | write-then-remove probe; leaves nothing behind                                           |

Every storage access is wrapped in try/catch; the page treats unwritable storage as blocking for a
fresh payment (`storage` stage).

<a id="without-the-gateway"></a>

## Without the gateway

If the gateway goes silent or loses its data, the receipt code alone is not enough: it gives the key,
not the contract. So, once `verifyPaymentContract` succeeds (never before), the page keeps a
`ContractBackup` (`src/lib/contract-backup.ts`): the verified parameters, address, payment id,
reference, nonce, contract version and the operator's numbers the address was derived with. It holds no
secret. It is saved in two places:

- `pay:<id>` in this browser, as `contract` of the attempt that registered (`useSaveContractBackup`);
- the PDF receipt, section **Recovery data**: one word, `agpay1` and the JSON in base58 with a checksum
  (letters and digits only, so line breaks and hyphens a PDF viewer adds do no harm and a typo is caught).

There is no recovery screen yet. The manual path, for a developer with this repository (any copy that
bundles the contract version) and the Arkade operator reachable:

```ts
const backup = decodeContractBackup(recoveryData); // line breaks from the PDF are fine
const code = parseReceiptCode(receiptCode);
const key = receiptKeyFromCode(code.code, backup.paymentId);
// Throws unless the contract's buyer key is this one, and it re-derives to the saved address.
const { params, derived, version } = await restoreContract(backup, key.pubkey);
const client = await connectSpendClient({ identity: SingleKey.fromHex(key.privateKey) });
const { coin, at } = pickPaymentCoin({
  coins: await readPaymentCoins(client, derived),
  params,
  hint: null,
});
```

`restoreContract` must get the key derived from the receipt code: it refuses a contract whose `buyerPk` is
another key, so recovery data someone else hands over cannot make the buyer sign for it. Then, by where
the coin is and the date: before `claimAt`, at `open`: `submitDispute(client,
buildSpend("dispute", { params, vtxo: coin, disputeScript: derived.disputeScript }), version)`; at
`disputed` after `arbitrateBy`: `submitUnsigned(buildSpend("fallback", { params, vtxo: coin, at }),
{ client, artifacts: version })`. The money lands in the wallet of the same key
([wallet.md](wallet.md#refund-wallet-on-the-pay-page-buyer)). A disputed coin must still be renewed
before its batch expires (`buildSpend("renew")`, in the last `renewalWindow`), which nobody does while
the gateway is down. The backup is tested to rebuild the contract offline; the path has not been run
against the operator.

## Server: register the buyer

`POST /api/pay/[id]/contract` (`src/app/api/pay/[id]/contract/route.ts`): `signedRoute`, signer
`body-pubkey`, body `{ pubkey, buyerRefundAddress }` (`registerBuyerSchema`), own pre-storage rate
limit bucket `checkout` (10/min per client IP, see [auth/flows.md](auth/flows.md)). Backend
`registerBuyer(paymentId, buyerPk, buyerRefundAddress, action)` (`mutations-checkout.ts`):

1. the payment must be `created` and not past `expiresAt`, its merchant not suspended (409, checked again in
   the compare-and-set of step 7; contracts already registered are unaffected), neither the merchant nor the buyer the arbiter (409, x-only comparison), and its stored `artifact` /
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
5. of a payment [priced in a currency](merchant.md#priced-payments), its sats are fixed now: `fixRate` reads DIA's
   signed quotes (about 3.5 s at most), only after every refusal above, so a doomed registration never reads the
   oracle; `amount = satsForPrice(price, rate)`, refused (409) above the 2,000,000,000-sat cap or below what the
   contract can pay out (`isPayableAmount`). Without a rate it is 503 and nothing is written: the link stays
   `created` and the same key can try again. A payment in sats never reads the oracle. The
   `NEXT_PUBLIC_FIAT_PRICING_ENABLED` flag gates creation only, not this;
6. `buildPaymentParams` with `ADMIN_PUBKEY` as `arbiterPk`, `claimAt = now + dispute window`
   (priced: `rate.fixedAt + dispute window`, so the two cannot disagree),
   `arbitrateBy = claimAt + arbitration`, `renewalWindow` from `RENEW_WINDOW_HOURS` (all
   `gatewayTiming()`, seconds), `paymentRef` from `(merchantPk, id, reference, nonce)`, dust from
   the operator and `BATCH_LIFETIME_SEC`; on a payment in sats the computed fee must equal the stored
   `fee` (409 otherwise: only a changed operator dust can cause it). A priced one has no stored fee: it is
   computed from the converted amount;
7. `deriveContract`, then a compare-and-set `updateMany where { id, status: created, expiresAt > now, merchant not suspended }`
   sets `awaiting_payment`, `buyerPubkey`, `buyerRefundAddress`, `buyerActionId` (the signed
   request), `payoutActionId` (the merchant's settings action of step 3, frozen like the fee
   action), `contractAddress`, `contractParams` (JSON text), `disputeScript` and `contractLeaves`
   (what the watcher reads instead of deriving, [lifecycle.md](lifecycle.md)), `claimAt`,
   `arbitrateBy`, and moves `expiresAt` to now + the pay window (`PAY_WINDOW_MINUTES`, default 10:
   until then it was the link's deadline; a coin after it is still accepted). If another
   registration won, the loser gets 409 (or 410 if it expired meanwhile).
   A priced payment writes `amount`, `fee`, `rate` (JSON text) and `quote_mac` in this same update, with
   `currency: { not: null }` in the `where` ([data.md](data.md#sealed-payments)): the winner's rate is the stored one.

Response `{ params, address, nonce }`.

| Status      | When                                                                                                                                                                                                                                                                                                                                                         |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 200         | Registered: the contract is frozen                                                                                                                                                                                                                                                                                                                           |
| 401/400/413 | Signature, nonce, body (see [auth/flows.md](auth/flows.md))                                                                                                                                                                                                                                                                                                  |
| 403         | Without the link's token (`x-payment-access`)                                                                                                                                                                                                                                                                                                                |
| 404         | Unknown payment id                                                                                                                                                                                                                                                                                                                                           |
| 409         | Not `created` (a buyer already registered, or paid/settled); another contract version; frozen fee action unverifiable; operator dust changed; a price that is too many or too few sats at this rate; merchant suspended ("This merchant cannot take new payments right now"); merchant payout settings unverifiable or on another operator; replayed request |
| 410         | Past `expiresAt`, or status `expired`                                                                                                                                                                                                                                                                                                                        |
| 422         | Body schema; refund address not on this operator                                                                                                                                                                                                                                                                                                             |
| 429         | Rate limit (before anything is stored)                                                                                                                                                                                                                                                                                                                       |
| 503         | Gateway not configured (no `APP_URL` in production, no `ADMIN_PUBKEY`, no valid signed fee address, fee address on another operator); priced payment with no usable exchange rate ("The exchange rate is not available right now. Try again in a moment.")                                                                                                   |

Anyone holding the payment link can register first (the link is the capability, and the page now
registers on **Pay {amount}**). The legitimate buyer then sees the `locked` stage ("Started on another
device") and pays nothing; the merchant can issue a new link. A link is single-use: once a buyer
started paying and the pay window lapsed, the payment is `expired` and the merchant creates a new one.

## Server: public view

`GET /api/pay/[id]` (`src/app/api/pay/[id]/route.ts`) → `getCheckoutView` (`query-checkout.ts`),
the full view only with the link's token ([above](#the-payment-link)), 404 for an unknown or malformed id, 409 for a payment whose stored terms are not the ones created, 429 past 240 reads a minute per client IP; `Cache-Control:
no-store` (the page reads it right after the buyer's own actions, [ddos.md](ddos.md#3-caching)). Returns `CheckoutView`: `id`, `status`, `amount`, `fee` (both null on a priced
payment until registration), `price` (`{ currency, value }` in cents, else null; the limited view has it too),
`rate` (the stored signed quotes and `fixedAt`, as written: what a browser is to verify; null before registration,
in sats, and when the column does not parse; not in the limited view),
`feeBps`, `description`, `items` (the line items, empty without; display data), `reference`, `nonce`, `expiresAt`, `successUrl`, `cancelUrl`, `network`,
`merchant { pubkey, displayName, payoutAction }` (`payoutAction`: the settings action frozen at
registration, `Payment.payoutActionId`, so a later payout change does not make an open payment's
page look tampered; before registration, and for payments registered before the
column existed, the merchant's current one), `feeAddressAction` (the action frozen with the
payment), `paidAmount` (the payment's coin as the watcher saw it, or null), `coinOutpoint` (the coin
the watcher follows), `contractVersion` (the hash of the payment's stored artifacts, a label the browser looks up in its own bundled registry: [contract.md](contract.md#contract-versions)), `buyerRelease` (legacy: true once the buyer stored a signed release that parses, `parseBuyerRelease`), `refundOffer` (`{ merchantShare, items }` once the merchant offered a partial refund, else null; `items` is the merchant's per-item breakdown, possibly empty; the PSBTs only through the endpoint above), `refundedAmount` (sats the buyer received on `refunded`), `refundedItems` (which lines that refund gave back, empty when none), `disputeOpened` (true once the buyer's reason is stored; the reason is never public), and `contract { params,
address, buyerPubkey, buyerRefundAddress, registration, claimAt, arbitrateBy }` (`registration`: the buyer's signed request, [above](#the-refund-address)) once registered (else null).

Never returned: the webhook URL or secret, `metadata`, the idempotency key, the artifacts.
`payoutAction` is published **only when its signed body is exactly `{ displayName, payoutAddress }`**
(`isPayoutOnlyAction`): settings saved before the payout/webhook split also carried `webhookUrl` in
the same signed body, and the signed bytes cannot be trimmed. Such a merchant gets `payoutAction:
null` (the page blocks with a `merchantScript` mismatch and registration answers 409) until it
saves its settings again.

## Resource → endpoint → backend

| Resource        | Hook (`src/hooks/checkout.ts`)                             | Endpoint                                                                                               | Backend                                                                          |
| --------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------- |
| Pay page view   | `useCheckoutView`                                          | `GET /api/pay/[id]` (public)                                                                           | `getCheckoutView` (`query-checkout.ts`)                                          |
| Gateway config  | `useGatewayConfig`                                         | `GET /api/public/config` (public)                                                                      | `getPublicConfig` (`query-settings.ts`)                                          |
| Operator info   | `useOperatorInfo`                                          | operator `GET /v1/info` (from the browser)                                                             | —                                                                                |
| Register buyer  | `useStartPayment` (`useRegisterBuyer`, `postSigned`)       | `POST /api/pay/[id]/contract` (signed, `body-pubkey`)                                                  | `registerBuyer` (`mutations-checkout.ts`)                                        |
| Local keys      | `useCheckoutKeys`, `useReceiptUnlock`                      | none (`localStorage`, React state)                                                                     | —                                                                                |
| Verify contract | `useContractVerification`                                  | none (in the browser)                                                                                  | `verifyPaymentContract` (`src/lib/contract/verify.ts`)                           |
| Lightning       | `useLightningPayment` (`src/hooks/lightning.ts`)           | none (the solver and the operator, from the browser); only `POST /api/pay/[id]/sync` after the forward | —                                                                                |
| Sync now        | `useCheckoutView` (each poll while awaiting)               | `GET`/`POST /api/pay/[id]/sync` (public, per-IP limit)                                                 | `syncPublicPayment` (`mutations-sync.ts`, [lifecycle.md](lifecycle.md))          |
| Coin            | `useReceiptCoin`                                           | operator indexer `getVtxos` (from the browser)                                                         | —                                                                                |
| Refund offer    | `useRefundOffer`, `useOfferCoin`, `useAcceptPartialRefund` | `GET /api/pay/[id]/refund-offer` (public); the operator (`submitTx`/`finalizeTx`), then `/sync`        | `getPublicRefundOffer` (`query-checkout.ts`), `cosignPartialRefund` (`spend.ts`) |
| Renew now       | `useRenewCoin` (`src/hooks/payments.ts`, no key)           | the operator (intent), then `/sync`                                                                    | `submitUnsigned` (`src/lib/contract/spend.ts`)                                   |
| Open dispute    | `useOpenDispute` (`postSigned`, key in the browser)        | the operator (`dispute`), `POST /api/pay/[id]/dispute` (signed, `payment-buyer`)                       | `submitDispute` (`spend.ts`), `storeDispute` (`mutations-dispute.ts`)            |

`GET /api/public/config` also publishes `timing: { disputeWindowSec, arbitrationSec,
renewalWindowSec, payWindowSec }` (`gatewayTiming()` in `src/lib/config.ts`), which the browser
checks the contract's dates against, and uses for the expiry bar (`payWindowSec`, from
`PAY_WINDOW_MINUTES`, default 10) and the fresh-`claimAt` rule above.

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
old operator until the app is rebuilt (the page would then block every contract on `operator` /
`address`).

`NEXT_PUBLIC_LIGHTNING_ENABLED` (`"true"` offers Lightning on the pay page, default off) and
`NEXT_PUBLIC_LN_REGISTRY_URL` (optional solver registry) are inlined at build time the same way
([checkout/lightning.md](checkout/lightning.md)). So is `NEXT_PUBLIC_PREVIOUS_ORIGINS`, the addresses this
gateway had before ([auth/flows.md](auth/flows.md#changing-the-gateways-domain)).

## Known limits

- **Link scanners** (email safe-link checkers that execute JavaScript) only open the page: the
  registration needs the **Pay {amount}** click, so they cannot burn a link. One that clicks buttons would
  still register a key nobody holds; the buyer then asks the merchant for a new link.
- **The code rests in this browser's `localStorage`.** A script on the origin can read it; the
  alternatives (IndexedDB with a non-extractable key, a passkey lock) were rejected for now. A buyer
  who neither saved the code nor keeps this browser's storage loses the ability to release, dispute
  or recover refunds: the code is the only copy of the key.
- **A slow retry can block its own contract.** If the retry's view fetch fails and the registration
  `POST` then succeeds more than 10 minutes after the attempt was first stored, the contract's
  `claimAt` no longer matches this browser's record and the page shows the contract as blocked. No
  funds are at risk; the buyer asks the merchant for a new link.
- **The expiry countdown is advisory** (the server's `expiresAt`, this browser's clock).
