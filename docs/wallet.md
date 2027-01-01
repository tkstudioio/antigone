# Domain: wallet (every signed-in user)

A basic Arkade wallet for the unlocked key, for merchants and the admin alike: see the balance,
**receive** (Arkade address, or on-chain boarding address) and **send** (to an Arkade address, or
to an on-chain address) outside the gateway. Ported from Antigone's wallet, on SDK 0.5.20 (`Wallet`,
`Ramps`), without the camera QR scanner. With `NEXT_PUBLIC_LIGHTNING_ENABLED` it also sends to and receives
from Lightning wallets: [wallet/lightning.md](wallet/lightning.md).

## One key, one address

The account key that signs in is the wallet's key: `Wallet.create({ identity: SingleKey.fromHex(key) })`.
Its Arkade address is the SDK's single-key default VTXO script, which is exactly what
`arkadeAddressForPubkey` derives ([merchant.md](merchant.md#arkade-addresses)); checked against
mutinynet, the two are identical. So the **payout address, the refund address and the wallet are the
same address**: payouts and refunds land where the user can spend them, and nothing has to be typed.
The server never sees the key or the wallet.

## Pages

| Route           | Page                            | Component                                                                     |
| --------------- | ------------------------------- | ----------------------------------------------------------------------------- |
| `/wallet`       | `(merchant)/wallet/page.tsx`    | `WalletOverview`: Send, Receive, balance with its chart, activity             |
| `/admin/wallet` | `(admin)/admin/wallet/page.tsx` | the same component (`area="admin"`: gateway fees land here, no payment links) |

Both are linked from their sidebar; `/wallet` is session-gated in `src/proxy.ts`. The overview is a
dashboard: **Withdraw** (`SendDialog`) and **Deposit** (`ReceiveDialog`) in the page header, a card with the spendable balance ("Incoming ·
confirming" appears under it only while on-chain funds wait for their batch), its change over the
chosen period and the balance chart ([below](#balance-chart)), an alert "Part of your balance needs refreshing" with a single
**Refresh balance** button when coins are within 3 days of expiry ([Coin expiry](#coin-expiry)), and
the activity list. Locked and offline states say what to do (the unlock window is global and opens
by itself; "Try now" retries the operator connection). `/wallet?tx=<txid>` scrolls to that
transaction and opens its detail (a paid-out payment links here).

### Balance chart

`WalletBalanceChart` (`src/components/wallet-balance-chart.tsx`, plain SVG) draws the balance over 7, 30
(default) or 90 days, or since the first transaction, as a stepped line; pointer or arrow keys read
the balance at a moment. The SDK keeps no past balances, so `balanceHistory`
(`src/lib/wallet/balance-history.ts`, unit-tested) walks the wallet history backwards from today's
off-chain balance (`total − boarding − contractLocked`: sats locked in a Lightning send have already left in the history). Unconfirmed on-chain deposits are left out until they settle.
Without any transaction there is no chart.

### Deposit

`ReceiveDialog` (**Deposit**) starts like Withdraw (`ChoiceList`, shared): how to deposit. **Back**
returns one step.

| Choice                                | Then                                                                              |
| ------------------------------------- | --------------------------------------------------------------------------------- |
| **Arkade**                            | the Arkade address                                                                |
| **Lightning** (with its flag on)      | the amount, then its invoice ([wallet/lightning.md](wallet/lightning.md#receive)) |
| **Bitcoin network**                   | the on-chain (boarding) address, plain: exchanges accept it                       |
| "Not sure? Use one code for …" (link) | one BIP21 URI with both addresses (`bitcoin:<boarding>?ark=<ark>`)                |

An address (`ReceiveAddress`) shows its QR with Copy and, where `navigator.share` exists, Share. **Set
an amount** adds one in sats, which turns the address into a payment request (`receiveValue`,
`src/lib/wallet/receive-uri.ts`: exact BTC decimal, integer arithmetic). While the dialog is open the
history is watched (it already polls every 10 s and refreshes on the operator's incoming-funds
notification): a received transaction that was not in the history when the dialog opened (or when the
history first loaded) turns it into "Deposit received" with the amount.

### Withdraw

`SendDialog` (**Withdraw**) asks one question at a time, with a stepper and **Back** on every step (the answers stay):

| Step | Arkade, Bitcoin network                               | Lightning invoice                        |
| ---- | ----------------------------------------------------- | ---------------------------------------- |
| 1    | how: **Arkade**, **Lightning** or **Bitcoin network** | the same                                 |
| 2    | the address                                           | the invoice (it states its amount)       |
| 3    | the amount (balance shown, **Max**)                   | review and confirm ("Withdraw {amount}") |
| 4    | review and confirm ("Withdraw {amount}")              | the outcome                              |
| 5    | the outcome                                           |                                          |

Lightning is offered only with its flag on. A Lightning address is accepted in place of the invoice and
then asks for the amount like the others. As soon as an address parses a chip says what it is
(`resolveDestination`, `src/lib/wallet/destination.ts`): "Your own address" or "Your account {name}
on this device" (**Between your wallets**), "External wallet", or "Bitcoin address (on-chain) ·
arrives after confirmation". Text that belongs to another method is not an error: the dialog offers to
switch to it. Of a BIP21 request with both addresses the chosen method's one is used, and its amount
is fixed. Sending to this wallet's own Arkade address is refused up front (it moves nothing). The
Arkade addresses of the other accounts saved on the device are derived from their public keys
(`arkadeAddressForPubkey`), nothing is unlocked. **Review**: from, to (same label), amount, arrival
note; errors stay here in plain words with "Try again". **Outcome**: amount, the relation, "Direct
transfer · no receipt" and **View transaction** (opens its detail in the list) / **Done**.

A direct transfer involves no smart contract, so it has **no receipt**; only payments (the
contract) do, and the UI never offers one for a transfer.

## Activity

`useWalletActivity` (`src/hooks/wallet.ts`) classifies the SDK history with the pure
`classifyHistory` (`src/lib/wallet/activity.ts`, unit-tested). The SDK only knows the net effect of a
transaction (no counterparty), so three sources are joined in, in this order of precedence:

| Kind           | Rule                                                                                                                                                                  | Row                                                                                                          |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `deposit`      | received and a boarding txid (tag `boarding`)                                                                                                                         | "Added from the Bitcoin network" (`Incoming · confirming` until settled)                                     |
| `payout`       | received and any of its txids is in one of the merchant's payments' `txids` (server lookup)                                                                           | "Payment from {description or reference}", "Paid out", links to `/payments/{id}`                             |
| `refund-sent`  | sent and matched to a payment the same way                                                                                                                            | "Payment {description}", links to it                                                                         |
| `self`         | the local send log says the send went to this account's own address or another account saved on the device; or the log of the receiving account says it came from one | "To your account {name}" / "Between your own addresses" / "From your account {name}", "Between your wallets" |
| `withdrawal`   | the log says on-chain; or an unlogged spend through a batch (tag `exit`) above 2,000 sats                                                                             | "Sent to a Bitcoin address", "arrives after network confirmation"                                            |
| `external-out` | a logged send to any other address, or any unlogged send                                                                                                              | "Sent to external wallet", shortened address                                                                 |
| `maintenance`  | an unlogged spend through a batch (tag `exit`) of at most 2,000 sats (a renewal fee)                                                                                  | "Network upkeep", hidden unless **Show network upkeep** is on                                                |
| `external-in`  | everything else received (including a batch-tagged receive)                                                                                                           | "Received", "From an external wallet"                                                                        |

Rows show a "Pending" badge until the SDK marks the transaction settled, are grouped under Today /
Yesterday / date, and open a detail dialog (status, date, counterparty with the full address
copyable, transaction id, explorer link; a "View payment" button for payouts and a muted "Direct
transfer · no receipt" line for transfers). Dates use the shared `formatDateTime`.

Known blind spots: sends made on another device, before this feature or after the browser storage
was cleared have no recorded destination (they show as "Sent to external wallet · Destination not
saved on this device"); an incoming transfer from another account is recognised only when that
account sent it from this same browser; the other accounts' on-chain (boarding) addresses are not
derived, so a send to one of them reads as a Bitcoin address; a payout paid to a payout address
other than the wallet never appears here; a payout can show as "Received" for a few seconds until
the watcher records its txid on the payment (the lookup re-polls every 30 s); the 2,000-sat upkeep
threshold is a heuristic.

### The local send log

At send time `useSendPayment` writes `{ txid, destination, kind: self | external | onchain,
toAccountPubkey?, amount, createdAt }` to `localStorage` (`antigone-pay-send-log-<pubkey>`,
`src/lib/wallet/send-log.ts`, newest 500 entries). A send to another account of the device also
writes an `in` entry into that account's log so its history says where the funds came from. The log
lives in this browser only: **it does not survive a device change, a cleared browser or a restore**,
and nothing is sent to the server.

### Payment lookup (txid → payment)

`GET /api/merchant/wallet/payments?txids=a,b,c` (session, at most 100 lowercase-hex ids, validator
`walletPaymentsQuerySchema` in `src/validators/wallet.ts`) answers `{ data: [{ txid, id,
description, reference, status }] }` for the txids that belong to a payment **of the session
merchant** (`lookupMerchantPaymentsByTxids`, `src/lib/backend/query-wallet.ts`; the `txids` JSON
column is narrowed with a substring match and checked exactly). The admin wallet does not call it:
fee income stays "Received".

## Code

| Piece                                        | Path                                                                                                                                                                                                         |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Wallet store (`wallet`, `addresses`, `init`) | `src/stores/wallet.ts`; IndexedDB per identity (`antigone-pay-wallet-<pubkey>`)                                                                                                                              |
| Hooks                                        | `src/hooks/wallet.ts`: `useWalletAutoInit`, `useWalletNotifications`, `useWalletBalance`, `useWalletTransactions`, `useWalletActivity`, `useDestinationContext`, `useSendPayment`                            |
| Mounted once                                 | `WalletRuntime` in `AppProviders` (`src/components/wallet-runtime.tsx`)                                                                                                                                      |
| UI                                           | `wallet-overview.tsx`, `wallet-activity.tsx` (list + detail), `send-dialog.tsx`, `receive-dialog.tsx` (+ `receive-address.tsx`), `common/choice-list.tsx`; `CopyButton showLabel` (`common/copy-button.tsx`) |
| Pure logic (tested)                          | `src/lib/wallet/{activity,balance-history,destination,receive-uri,send-log}.ts`                                                                                                                              |
| Destination parser                           | `src/lib/ark/payment-uri.ts` (`parseDestination`: Arkade, on-chain, BIP21; Lightning is parsed first by `parseLightningDestination`)                                                                         |

`useWalletAutoInit` builds the wallet when a key is unlocked (retrying with backoff while the operator
is unreachable) and clears it when the key goes (sign out, idle lock): `clear` stops the Lightning session,
lets sends and renewals in flight finish (90 s at most) and disposes the SDK wallet, whose background renewals
hold the key. A wallet that finishes building after its key was locked or switched is
disposed, never installed. Incoming funds refresh the queries
(`notifyIncomingFunds`); the 10 s / 30 s polling is the fallback. Sending to an Arkade address is
`wallet.send` (returns the Arkade txid); to an on-chain address it is
`new Ramps(wallet).offboard(address, fees, amount)`, a collaborative exit settled in the next batch
(returns the commitment txid). `sendFromWallet` returns that txid.

## Prefilled addresses

- **Merchant settings** (first setup, no stored merchant): the payout address is the wallet's address
  and the display name is the username; saving is one signed click. Never over something the merchant
  typed, and a stored merchant keeps its signed values.
- **Checkout refund address**: optional. Left empty, the checkout registers the buyer key's own
  wallet address as the refund script (`walletAddressForKey`); the browser checks that the contract
  uses exactly it, or the address the buyer entered ([checkout.md](checkout.md#the-refund-address)).

## Coin expiry

Wallet coins expire with their batch (7 days on mutinynet), and a payout inherits the expiry of the
contract coin it came from. The SDK's `VtxoManager` renews coins less than 3 days from expiry in the
background, but only while a page with the key unlocked is open (the server has no key).
`WalletOverview` therefore shows `ExpiringCoinsAlert` ("Part of your balance needs refreshing") when
`useWalletExpiringCoins` (`getExpiringVtxos(WALLET_EXPIRY_WARNING_MS)`, 3 days, polled every
minute) finds any: their total and one **Refresh balance** button (`useRenewWalletCoins` →
`renewVtxos`, one intent, waits for the next batch).

Known limits: the wallet needs the operator reachable; the on-chain balance shows as "Incoming · confirming"
until the next batch settles it; a lost key is a lost wallet (the seed phrase is the backup).

## Refund wallet on the pay page (buyer)

The buyer's key derives from the receipt code, and on a code-born payment where the buyer entered no
[refund address](checkout.md#the-refund-address) the refund script is the
default Arkade address of that key (`walletAddressForKey`, `refundsToBuyerKey`,
`src/lib/refund-wallet.ts`), so the receipt code is also the key to the refunded money.
`ReceiptRefundWalletCard` (`src/components/receipt-refund-wallet-card.tsx`, mounted by `PaymentPage`
once the contract is **verified**) then starts
`useRefundWallet` (`src/hooks/refund-wallet.ts`): an SDK `Wallet` of the unlocked key with
**in-memory repositories** (only the covenants of its Lightning swaps are stored, in localStorage:
[checkout/lightning.md](checkout/lightning.md#storage-and-reload)), separate from the global
wallet store, disposed when the key is locked, the card unmounts or the key changes.

With a refund address of the buyer's own, no refund comes here and none is awaited: the card ("Your payment
wallet") is drawn only for money of a Lightning payment that was not sent on, or a stored Lightning send.

The card ("Your refund") is drawn only when the balance is above 0, the payment is `refunded`,
`resolved` or `disputed`, or (with Lightning enabled) this browser stored a Lightning send of the
payment (the wallet still starts to read the balance); it shows the balance (30 s
refresh; at 0: "Nothing to collect yet. Your refund will show up here."), **Send to my wallet** (an Arkade or on-chain address or BIP21 URI, parsed by
`parseDestination`; the amount defaults to the whole balance; a confirmation lists destination and
amount; the send is `sendFromWallet(wallet, …)`, `src/lib/ark/send.ts`, shared with
`useSendPayment`) and, when coins are within 3 days of expiry, an alert with **Refresh now**
(`renewVtxos`). While the payment page is open the SDK's background auto-renew (`VtxoManager`) also
renews them; both stop when the page closes, so coins left in the wallet can expire. After a send
the card keeps a "Sent." line even when the balance reaches 0 ("Sent. Nothing is left to collect.").

Known limit: the refund wallet is found through the operator's **current** signer key and exit
delay (`walletAddressForKey` with the browser's operator info). If the operator rotates them, the
contract's refund script stays the old address, `refundsToBuyerKey` no longer matches and the card
hides refunds made to it. The receipt code still controls those funds; recovering them is manual
(a wallet built for the old signer key and exit delay).

**Lightning** (`NEXT_PUBLIC_LIGHTNING_ENABLED`, [checkout/lightning.md](checkout/lightning.md)): on an
unpaid, verified payment the pay page also starts this wallet, to receive the swap and forward it to
the contract. When the sats wait in it after a failed forward, the card (`RefundWalletBody`, over
the wallet already started, titled "Your payment wallet") offers **Complete payment**, which sends
them to the merchant's contract.
With the same flag the card also has **Send to Lightning** (`LightningSend`): the buyer pastes an
invoice made for the amount the card states (the balance minus the Lightning fee), or enters a
Lightning address that the page asks for that amount, and a swap from the browser pays it
([checkout/lightning.md](checkout/lightning.md#send-to-lightning-refund-wallet)). `RefundWalletBody`
takes the `paymentId` for that: the sends are stored per payment in this browser, and while there are
any the card stays visible at a balance of 0, because a send that fails is taken back only while
`LightningSend` is mounted.
