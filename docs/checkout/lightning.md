# Paying with Lightning on the pay page

A buyer on `/pay/<id>` can pay with any Lightning wallet. It happens entirely in the buyer's browser:
a swap delivers the sats to the wallet of the receipt key, and the browser then sends them to the
verified contract address. The gateway never sees an invoice, preimage, swap record or key; its only
part is the usual `POST /api/pay/<id>/sync`, and the watcher sees an ordinary coin. No API, database
or contract change. Design and trust analysis: [../lightning-design.md](../lightning-design.md).

## Code

| Piece                             | Path                                                                                                                                                                                                                            |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Hook (client, quote, forward)     | `useLightningPayment` (`src/hooks/lightning.ts`)                                                                                                                                                                                |
| Swap client (lazy `import()`)     | `src/lib/lightning/client.ts`: the only module that loads `@arkade-os/swap`                                                                                                                                                     |
| Stage machine                     | `src/lib/lightning/stage.ts` (`lightningStage`, `lightningActivity`)                                                                                                                                                            |
| Limits, fee ceiling, forward gate | `src/lib/lightning/guards.ts`, `config.ts`                                                                                                                                                                                      |
| Forward                           | `src/lib/lightning/forward.ts` (`forwardToContract`)                                                                                                                                                                            |
| Storage                           | `src/lib/lightning/store.ts` (`LocalSwapRepository`), `contracts.ts` (`SwapContractRepository`)                                                                                                                                 |
| UI                                | `src/components/lightning-panel.tsx` (`PaymentMethods`, `LightningPanel`), `lightning-send.tsx` (`LightningSend`), `CheckoutLightningLate` (`checkout-stage-notices.tsx`), `payment-page.tsx`, `receipt-refund-wallet-card.tsx` |

The signed-in wallet reuses the client, the quotes and the send planning with its own storage and
runtime: [../wallet/lightning.md](../wallet/lightning.md). `planSend` takes an optional `sats` for it; the
pay page never passes one, so a Lightning address is still asked for everything the wallet can send.

## When it is there

`NEXT_PUBLIC_LIGHTNING_ENABLED=true` (default off: no wallet, no tab, no text), and for a
**verified**, unpaid payment, wherever its refunds go (the swap always pays the receipt key's wallet, also when
the buyer entered a [refund address](../checkout.md#the-refund-address)). The pay page then starts that wallet (`useRefundWallet`) and the hook over
it, at page level, so a swap survives the change from `pay` to `lightning-late`. Once the payment has
a coin both stop, before the receipt sections start their own wallet of the same key.

The "Arkade" | "Lightning" tab is offered once the wallet is ready, for amounts of 330..5,000,000
sats and with at least 2 minutes of the pay window left. A started swap keeps its tab after that, and
the tab is forced (no Arkade QR, which would invite a second payment) while the sats are moving
(`settling`, `claimed`, `forwarding`, `forwarded`) or wait in the wallet after a failed forward.
`NEXT_PUBLIC_LIGHTNING_ENABLED` and `NEXT_PUBLIC_LN_REGISTRY_URL` (optional solver registry, default:
the package's one for the network) are **inlined at build time**, never read from the gateway.

## Flow

Selecting the tab quotes the fee (nothing is created). **Get Lightning invoice** quotes again and
creates the swap: it is stored before the invoice is shown, and the invoice amount must equal the
quote. The payer pays `amount + fee`; the fee is the solver's, refused above `100 + ceil(amount × 1 %)`
sats. The swap client claims `amount` into the receipt key's wallet, the browser forwards it to
`verified.address` and asks for a sync.

| Stage             | Shows                                                                                                |
| ----------------- | ---------------------------------------------------------------------------------------------------- |
| `idle`, `quoting` | "Getting the Lightning fee…" (`idle` shows nothing once the window ended)                            |
| `quoted`          | fee, total, **Get Lightning invoice**                                                                |
| `creating`        | spinner                                                                                              |
| `invoice`         | QR of `lightning:<bolt11>`, copy row, total, invoice expiry countdown                                |
| `settling`        | "Payment received, completing…"                                                                      |
| `claimed`         | **Complete payment**                                                                                 |
| `forwarding`      | "Completing your payment…"                                                                           |
| `forwarded`       | "Payment sent, confirming…" and the txid                                                             |
| `invoice-expired` | "no longer valid", **New invoice** ("I didn't pay it: new invoice" under the [warning](#maybe-paid)) |
| `refused`         | the reason (fee, unavailable, a forward guard); **Try again** only for `insufficient`                |
| `failed`          | the error; **Try again** unless the sats already wait in the wallet                                  |

After the pay window the page shows `lightning-late` instead of `expired` while a payment is `active`
(invoice, settling, forwarding, forwarded, or an invoice that may have been paid) or `funds-waiting`: "The time
to pay has ended" and the panel only, no Arkade QR and no new invoice.

<a id="maybe-paid"></a>

**"Did you already pay a Lightning invoice?"** (`MaybePaidNotice`). The page cannot know that an invoice was not
paid: the solver may be about to lock the sats, the indexer may not answer, the swap may not resume. So while the
browser holds a swap that was not collected, other than the live invoice while its own tab shows it (on the Arkade tab
that one counts too), and its refund time (about 2 h after the invoice) has not passed (`maybePaidUntil`, read from
`ln:<id>`, not from the client), this warning stands above both methods and every stage: keep the page open or
reload it, do not pay again, and when the payer's wallet should have the money back. When the stored swaps could not
be reopened, **Try again** reopens them and makes no invoice.

## Forward

The browser forwards **by itself once** per page load, only where the swap records are, once the
wallet shows the coin. Otherwise the buyer clicks **Complete payment** (the panel, or the refund
wallet card, which appears when the sats wait there; this also works on another device with the
receipt code). One forward at a time per payment (Web Lock `ln-forward:<id>`, where the browser has
it). The view is fetched fresh, then in order:

1. a forward already recorded in this browser → `already-forwarded`;
2. a funded coin already at the verified open script (read from the indexer) → `already-funded`;
3. the payment is not `awaiting_payment`/`expired` with a contract and no `paidAmount` → `status`;
4. less than 1 hour to the verified `claimAt` → `claim-soon`;
5. the wallet holds less than `amount` → `insufficient`.

It sends `amount`, or the whole balance when the change would be below dust.

<a id="bad-rate"></a>

## A rate that does not verify

When a priced payment's rate is bad ([../contract.md](../contract.md#rate-check)) the hook is **held**
(`useLightningPayment({ held })`): no quote, no invoice, no forward, automatic or by hand. The swap
client stays, so sats already paid are still claimed into the receipt key's wallet. The page shows
`blocked` (`expired` once the window ended with nothing under way) with the payment wallet card below it
(no **Complete payment**: the buyer sends the money to their own wallet) and the receipt code. While a payment may be under way the alert says not to pay
again and to keep the page open, not that nothing was paid.

## Storage and reload

Two `localStorage` keys. `ln:<id>`: `{ records, rfqSwaps, swaps, forward?: { txid, at } }` (`records` hold
the preimage salt: the receipt code alone cannot resume a swap). `ln:<id>:contracts`: the
covenant each swap is locked in, which the package keeps only in the wallet's contract store and cannot
rebuild. The page's wallet keeps everything else in memory (`SwapContractRepository`). A reload with records
reopens the client over both, and it claims a paid swap.

- **Written before anything is shown.** A covenant or a record that cannot be stored means no invoice and no
  send (`SwapStorageError`).
- **Never deleted**, neither the records nor the covenants: a swap may still be open, also in another tab.
  About 7 KB each covenant.
- **What a later user of the browser can read there**: that a Lightning payment was made, its amounts, invoice,
  addresses and public keys. No private key, preimage or receipt code is in either key, and nothing there moves
  money without the receipt code (which `pay:<id>` holds in the browser that paid, [checkout.md](../checkout.md)).
- **A swap that cannot be resumed** (made before 2026-12-28, or its covenant is gone or does not open) is never
  collected here. The package only warns and answers the bare record (`notResumed`): its QR is not shown again, and
  the [warning](#maybe-paid) stays until its refund time.

## Send to Lightning (refund wallet)

The reverse direction, for sats that sit in the receipt key's wallet (a refund, a partial refund, a
Lightning payment that was never forwarded): **Send to Lightning** on the refund wallet card
(`LightningSend` in `src/components/lightning-send.tsx`, mounted by `RefundWalletBody`; hook
`useLightningSend`; library `src/lib/lightning/send.ts`; same flag). Again only the buyer's browser,
the solver and the operator take part: the gateway never sees the invoice, the address or the swap.
Measurements: [../lightning-spike-findings.md](../lightning-spike-findings.md#outbound-spike-2026-12-23).

An invoice pins its amount and the fee comes on top, so "send everything" needs the amount first:

- **The amount to invoice.** The card states it with a copy button: `maxInvoiceSats(balance)` =
  `balance − (50 + ceil(balance × 0.3 %))`, the solver's card formula (`LN_SEND_FEE_FLAT`,
  `LN_SEND_FEE_BPS`), capped at 5,000,000; nothing is offered below an invoice of 330 sats (a
  balance of 382). It is only a suggestion: the quote of the real invoice decides.
- **A pasted invoice** (`lntbs…`, with or without `lightning:`) is paid as it is. Refused before
  any quote: no amount (or a fraction of a sat), expired or expiring within a minute, outside
  330..5,000,000, at or above the balance. Then the solver's binding quote (`quoteSend`: the take
  must be the invoice amount, the give exactly invoice + fee, the fee at most `100 + ceil(1 %)`);
  an invoice whose cost is above the balance is refused with the amount that fits. A smaller
  invoice is fine: the confirmation says what stays in the wallet.
- **A Lightning address** (`name@domain`, LNURL-pay, LUD-16), already filled in when the buyer gave one before
  paying that has no Arkade address behind it: the browser fetches
  `https://<domain>/.well-known/lnurlp/<name>`, then the callback with `amount` =
  `maxInvoiceSats(balance)` (within the address's own limits), and accepts only an invoice of
  **exactly** that amount (`requestAddressInvoice`). If the real fee is above the estimate it asks
  once more for that much less. A domain that cannot be reached (network, or CORS: a page cannot
  tell them apart), answers an error or returns another amount stops there, with a message that
  says to paste an invoice instead. The domain sees the buyer's IP address and the amount.

**Review Lightning payment** runs that (`planSend`, pure and tested) and opens a confirmation: the
recipient gets, the Lightning fee, what leaves the wallet, what stays in it. **Send** accepts
**that quote** (`acceptSend`; a quote lasts about 2 minutes, an expired one says "review it
again"): the swap record is stored first, then the wallet funds the solver's lockup.

| Send (`sendStatus`) | Package outcome                            | The card shows                                                                   |
| ------------------- | ------------------------------------------ | -------------------------------------------------------------------------------- |
| `sending`           | `accepted`, `funding`, `funded`            | "Sending N sats…", what left the wallet and from when it comes back otherwise    |
| `paid`              | `paid`                                     | "Sent N sats over Lightning (fee F)"                                             |
| `returning`         | `refunding`                                | "did not go through", the sats are coming back, keep the page open               |
| `returned`          | `refunded`                                 | "did not go through: N sats came back to this wallet"                            |
| `stuck`             | `failed`, `needs_recovery`                 | the swap's failure text; reopen this page after the refund time                  |
| (`lost`)            | not resumed ([above](#storage-and-reload)) | "can't be followed": the page cannot tell whether it was sent; ask the recipient |

**Storage and recovery.** Sends have their own store, `localStorage` key `ln:<paymentId>:send`
(`sendStoreId`, the same `LocalSwapRepository`), separate from the pay-side `ln:<paymentId>` so
neither flow sees the other's swaps; their covenants are together in `ln:<paymentId>:contracts`. A send that never completes is taken back by the swap client
after the lockup's refund time (about 3.5 hours after the send), and only by a client opened over
its record: `useLightningSend` reopens it whenever that key holds records, so reopening the payment
page **in the same browser** is the recovery. The card therefore stays on the page while this browser
holds a send of the payment, also at a balance of 0 (`hasLightningRecords(sendStoreId(paymentId))`).

## Known limits

- **The refund of a send that fails was never seen**, nor its texts. After a reload it is proven only with the package's
  own swap manager over stored records (`contracts.test.ts`). A send that arrives was: 1,944 of
  2,000 refunded sats, to the invoice of a merchant's wallet (`e2e/lightning/lightning.spec.ts`).
- A send that fails is refundable only from the browser that made it (the record), like a swap.
- The few sats an "everything" send may leave (the estimate can be a sat off) stay in the wallet.
- Only a Lightning address is resolved, not a raw `lnurl1…` string; the invoice's description hash
  is not checked against the address's metadata (the amount is). No Lightning address was resolved
  live (none known on mutinynet): only the "cannot be reached" path ran in a browser.
- The page must stay open for the claim: no executor is used.
- A swap resumes only in the browser that created it (the salt is in `ln:<id>`, its covenant beside it).
- Refund of an unclaimed swap is untested: the payer getting their sats back after the HTLC refund
  time (~2 h) relies on the hold invoice. So does claiming an older invoice.
- Two tabs each run a swap client (untested).
- With the flag on, every buyer's pay stage starts a wallet of the receipt key.
- Mutinynet only.
