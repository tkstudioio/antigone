# Paying with Lightning on the pay page

A buyer on `/pay/<id>` can pay with any Lightning wallet. It happens entirely in the buyer's browser:
a swap delivers the sats to the wallet of the receipt key, and the browser then sends them to the
verified contract address. The gateway never sees an invoice, preimage, swap record or key; its only
part is the usual `POST /api/pay/<id>/sync`, and the watcher sees an ordinary coin. No API, database
or contract change. Design and trust analysis: [../lightning-design.md](../lightning-design.md).

## Code

| Piece                             | Path                                                                                                                  |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Hook (client, quote, forward)     | `useLightningPayment` (`src/hooks/lightning.ts`)                                                                      |
| Swap client (lazy `import()`)     | `src/lib/lightning/client.ts`: the only module that loads `@arkade-os/swap`                                           |
| Stage machine                     | `src/lib/lightning/stage.ts` (`lightningStage`, `lightningActivity`)                                                  |
| Limits, fee ceiling, forward gate | `src/lib/lightning/guards.ts`, `config.ts`                                                                            |
| Forward                           | `src/lib/lightning/forward.ts` (`forwardToContract`)                                                                  |
| Storage                           | `src/lib/lightning/store.ts` (`LocalSwapRepository`)                                                                  |
| UI                                | `src/components/lightning-panel.tsx` (`PaymentMethods`, `LightningPanel`), `payment-page.tsx`, the refund wallet card |

## When it is there

`NEXT_PUBLIC_LIGHTNING_ENABLED=true` (default off: no wallet, no tab, no text), and for a
**verified**, unpaid payment whose refund script is the receipt key's own wallet address
(`refundsToBuyerKey`). The pay page then starts that wallet (`useRefundWallet`) and the hook over
it, at page level, so a swap survives the change from `pay` to `lightning-late`. Once the payment has
a coin both stop, before the management cards start their own wallet of the same key.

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

| Stage             | Shows                                                                                 |
| ----------------- | ------------------------------------------------------------------------------------- |
| `idle`, `quoting` | "Getting the Lightning fee…" (`idle` shows nothing once the window ended)             |
| `quoted`          | fee, total, **Get Lightning invoice**                                                 |
| `creating`        | spinner                                                                               |
| `invoice`         | QR of `lightning:<bolt11>`, copy field, total, invoice expiry countdown               |
| `settling`        | "Payment received, completing…"                                                       |
| `claimed`         | **Complete payment**                                                                  |
| `forwarding`      | "Sending the payment to the contract…"                                                |
| `forwarded`       | "Payment sent, confirming…" and the txid                                              |
| `invoice-expired` | "Nothing was paid", **New invoice**                                                   |
| `refused`         | the reason (fee, unavailable, a forward guard); **Try again** only for `insufficient` |
| `failed`          | the error; **Try again** unless the sats already wait in the wallet                   |

After the pay window the page shows `lightning-late` instead of `expired` while a payment is `active`
(invoice, settling, forwarding, forwarded) or `funds-waiting`: the panel only, no new invoice.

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

## Storage and reload

`localStorage` key `ln:<id>`: `{ records, rfqSwaps, swaps, forward?: { txid, at } }` (`records` hold
the preimage salt: the receipt code alone cannot resume a swap). A reload with records reopens the
client, which claims a paid swap. The records are **not** cleared after payment, so an older unpaid
invoice stays claimable.

## Known limits

- The page must stay open (or be reopened) for the claim: no executor is used.
- A swap resumes only in the browser that created it (the salt is in `ln:<id>`).
- Refund of an unclaimed swap is untested: the payer getting their sats back after the HTLC refund
  time (~2 h) relies on the hold invoice. So does claiming an older invoice.
- Two tabs each run a swap client (untested).
- With the flag on, every buyer's pay stage starts a wallet of the receipt key.
- Mutinynet only.
