# Domain: wallet (every signed-in user)

A basic Arkade wallet for the unlocked key, for merchants and the admin alike: see the balance,
**receive** (Arkade address, or on-chain boarding address) and **send** (to an Arkade address, or
to an on-chain address) outside the gateway. Ported from Antigone's wallet, on SDK 0.5.20 (`Wallet`,
`Ramps`), without Lightning, swaps or the camera QR scanner.

## One key, one address

The account key that signs in is the wallet's key: `Wallet.create({ identity: SingleKey.fromHex(key) })`.
Its Arkade address is the SDK's single-key default VTXO script, which is exactly what
`arkadeAddressForPubkey` derives ([merchant.md](merchant.md#arkade-addresses)); checked against
mutinynet, the two are identical. So the **payout address, the refund address and the wallet are the
same address**: payouts and refunds land where the user can spend them, and nothing has to be typed.
The server never sees the key or the wallet.

## Pages

| Route           | Page                            | Component                                                  |
| --------------- | ------------------------------- | ---------------------------------------------------------- |
| `/wallet`       | `(merchant)/wallet/page.tsx`    | `WalletOverview`: balance, Receive, Send, transactions     |
| `/admin/wallet` | `(admin)/admin/wallet/page.tsx` | the same component, for the arbiter's key (fees land here) |

Both are linked from their sidebar; `/wallet` is session-gated in `src/proxy.ts`. `ReceiveDialog` (QR
and copy, tabs Arkade / On-chain) and `SendDialog` (paste a destination, amount in sats unless a BIP21
URI carries one; an on-chain destination shows that the exit is slower).

## Code

| Piece                                        | Path                                                                                                                                |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Wallet store (`wallet`, `addresses`, `init`) | `src/stores/wallet.ts`; IndexedDB per identity (`antigone-pay-wallet-<pubkey>`)                                                     |
| Hooks                                        | `src/hooks/wallet.ts`: `useWalletAutoInit`, `useWalletNotifications`, `useWalletBalance`, `useWalletTransactions`, `useSendPayment` |
| Mounted once                                 | `WalletRuntime` in `AppProviders` (`src/components/wallet-runtime.tsx`)                                                             |
| Destination parser                           | `src/lib/ark/payment-uri.ts` (`parseDestination`: Arkade, on-chain, BIP21; no Lightning)                                            |

`useWalletAutoInit` builds the wallet when a key is unlocked (retrying with backoff while the operator
is unreachable) and clears it when the key goes (sign out). Incoming funds refresh the queries
(`notifyIncomingFunds`); the 10 s / 30 s polling is the fallback. Sending to an Arkade address is
`wallet.send`; to an on-chain address it is `new Ramps(wallet).offboard(address, fees, amount)`, a
collaborative exit settled in the next batch.

## Prefilled addresses

- **Merchant settings** (first setup, no stored merchant): the payout address is the wallet's address
  and the display name is the username; saving is one signed click. Never over something the merchant
  typed, and a stored merchant keeps its signed values.
- **Checkout refund address**: there is none to enter. The checkout registers the buyer key's own
  wallet address as the refund script (`walletAddressForKey`); the browser checks that the contract
  uses exactly it ([checkout.md](checkout.md)).

## Coin expiry

Wallet coins expire with their batch (7 days on mutinynet), and a payout inherits the expiry of the
contract coin it came from. The SDK's `VtxoManager` renews coins less than 3 days from expiry in the
background, but only while a page with the key unlocked is open (the server has no key).
`WalletOverview` therefore shows `ExpiringCoinsAlert` when `useWalletExpiringCoins`
(`getExpiringVtxos(WALLET_EXPIRY_WARNING_MS)`, 3 days, polled every minute) finds any: their total,
the first expiry and **Renew now** (`useRenewWalletCoins` → `renewVtxos`, one intent, waits for the
next batch).

Known limits: the wallet needs the operator reachable; the on-chain balance shows as "Onboarding"
until the next batch settles it; a lost key is a lost wallet (the seed phrase is the backup).

## Refund wallet on the receipt (buyer)

A payment whose refund script is the default Arkade address of the buyer's own key
(`refundsToBuyerKey`, `src/lib/refund-wallet.ts`) refunds into that wallet, so the receipt code is
also its key. `ReceiptRefundWalletCard` (`src/components/receipt-refund-wallet-card.tsx`, mounted by
`Receipt` once the contract is verified) shows it only when that holds, and only then does
`useRefundWallet` (`src/hooks/refund-wallet.ts`) start: an SDK `Wallet` of the unlocked key with
**in-memory repositories only** (nothing in IndexedDB or localStorage), separate from the global
wallet store, and disposed when the key is locked, the card unmounts or the payment changes. The
card shows the balance ("No refunds on this receipt" at 0), an expiry alert with **Renew** when a
coin is within 3 days of expiry, and **Send to my wallet** (destination parsed by `parseDestination`,
amount defaulting to the whole balance, confirmation listing destination and amount). The send logic
is `sendFromWallet(wallet, …)` (`src/lib/ark/send.ts`), shared with `useSendPayment`.

## Refund wallet on the receipt

The buyer's key derives from the receipt code, and refunds go to that key's default Arkade address, so
the code is also the key to the refunded money. `ReceiptRefundWalletCard` (`useRefundWallet`,
`src/hooks/refund-wallet.ts`) shows it on the receipt page, only for a **verified** contract whose
refund script is that address (`refundsToBuyerKey`). It is not the global wallet store: an SDK
`Wallet` created from the unlocked key with in-memory repositories (nothing in IndexedDB or
localStorage), disposed when the key goes, the page closes or the key changes. The card shows the
balance (30 s refresh), **Send to my wallet** (an Arkade or on-chain address or BIP21 URI, with a
confirmation; the same `sendFromWallet` as the main wallet) and, when coins are within 3 days of
expiry, an alert with **Renew** (`renewVtxos`). While the receipt is open the SDK's own background
auto-renew (`VtxoManager`) also renews them; both stop when the page closes, so coins left in the
wallet can expire. After a send the card keeps a "Sent." line even when the balance reaches 0.
