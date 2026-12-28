# Lightning in the signed-in wallet

`/wallet` and `/admin/wallet` can pay a Lightning invoice or address and receive over Lightning. A swap
in the browser does it, between the account's own Arkade wallet and a solver. **The gateway learns
nothing**: no invoice, address, swap or key reaches it. Behind `NEXT_PUBLIC_LIGHTNING_ENABLED`; when it is
off no swap code is loaded and the wallet looks as before. The pay page's Lightning
([../checkout/lightning.md](../checkout/lightning.md)) shares the client, quotes, limits and fee ceiling.

## Code

| Piece                           | Path                                                                                                                                      |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Runtime (every signed-in page)  | `useLightningRuntime` in `WalletRuntime`; store `src/stores/lightning.ts`                                                                 |
| One client across tabs          | `src/lib/lightning/session.ts` (`startLightningSession`)                                                                                  |
| Hooks                           | `src/hooks/wallet-lightning.ts`: `useWalletSwaps`, `useReviewLightning`, `usePayLightning`, `useCreateLightningInvoice`, `useRecoverSwap` |
| Records to statuses, duplicates | `src/lib/lightning/wallet-swaps.ts` (pure, tested)                                                                                        |
| Swap package (lazy `import()`)  | `src/lib/lightning/client.ts`: `openWalletLightningClient`, `readWalletSwaps`                                                             |
| UI                              | `send-dialog.tsx` + `send-lightning.tsx`, `receive-dialog.tsx` + `receive-lightning.tsx`, `wallet-lightning.tsx`                          |

## Storage

IndexedDB `antigone-pay-lightning-<pubkey>`, one database per account, never mixed with the pay page's
`localStorage` records. The wallet's client runs in every signed-in tab: IndexedDB writes one record at a
time and claims the funding of a swap atomically, where `localStorage` would rewrite the whole list and
could lose another tab's record. A receive's record holds the salt of its preimage: **losing it before the
claim loses that payment** (it goes back to the payer).

## The session

`WalletRuntime` starts a session as soon as the key is unlocked and stops it on sign-out or when the key locks (15 idle minutes,
[../auth/keys-vault.md](../auth/keys-vault.md)). Its client
claims what was paid to the wallet and takes back sends that did not complete, on any page, with no dialog
open.

- One tab leads, by the Web Lock `antigone-pay-lightning-<pubkey>`. The others wait and take over when it
  closes. A tab where the user reviews a payment or creates an invoice takes the lead; the previous leader
  closes its client. Without Web Locks every tab runs its own.
- A client follows only the swaps stored when it opens, so creating or funding a swap and opening a client
  exclude each other (`…-write` lock).
- A client that cannot open is retried every 30 seconds; the wallet page says so when swaps are pending.
- Every tab reads the swaps from storage (every 3 s while one is unfinished, else 15 s).

| Event                        | What happens to a swap in flight                                                                             |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Dialog closed, page changed  | nothing: the session goes on                                                                                 |
| Reload, sign-out, locked key | it waits; the next unlock of the account **in this browser** resumes it                                      |
| Browser closed               | a send resolves by itself or waits to be taken back; a receive must be claimed in ~2 h                       |
| Browser data cleared         | a paid, unclaimed receive goes back to the payer; an uncompleted send can no longer be taken back by the app |

## Send

**Lightning** is a method of the Withdraw dialog ([../wallet.md](../wallet.md#withdraw)): it takes an invoice
(`lntbs…`, with or without `lightning:`) or a Lightning address. An invoice fixes the amount and goes
straight to the review (one without an amount is refused); for an address the next step asks the amount,
which is what the recipient gets (**Max** leaves room for the fee), and an invoice for any other amount is
refused. **Continue** asks for the solver's binding quote (`planSend`, `quoteSend`) and shows recipient, amount,
invoice, fee, what leaves the wallet and what stays. Limits: 330..5,000,000 sats, fee at most
`100 + ceil(1 %)`. **Withdraw {amount}** accepts exactly that quote, which lasts about 2 minutes.

**Never twice.** `paymentConflict` compares payment hashes, before the quote and again under the write lock
before paying: an invoice that was paid, or whose earlier attempt is not proven to be back (with its refund
transaction) or never sent, is refused; so is an invoice of this wallet. If paying fails after the swap was
stored, the sats may already have left: the dialog then follows that swap instead of offering a retry (a
Lightning address would issue a second invoice), and the session reopens to find out.

**A send that fails** is taken back after the lockup's refund time (~3.5 h). Until then "Lightning in
progress" on the wallet page says when. **Try to recover** (`client.recover`) appears for a blocked one
after that time.

## Receive

**Lightning** in the Deposit dialog takes an amount and creates an invoice (valid ~30 min). The wallet gets
exactly the amount; the payer pays the fee on top. The invoice must ask what the quote said, or it is not
shown. **Back** returns to the amount; the invoice stays payable. The dialog can be closed, but the app must stay open and unlocked (an open invoice
defers the idle lock until 2 minutes past its expiry): a payment not claimed within
~2 h of the invoice goes back to the payer. Open invoices stay listed on the wallet page.

| Status     | Meaning                                                              |
| ---------- | -------------------------------------------------------------------- |
| `waiting`  | unpaid, still valid                                                  |
| `arriving` | paid, being claimed                                                  |
| `received` | in the wallet                                                        |
| `expired`  | nobody paid it                                                       |
| `missed`   | paid but not claimed in time (listed for a day)                      |
| `stuck`    | the solver locked less than agreed, or the claim failed: not claimed |

## Activity

Swaps are joined to the wallet history by transaction id (`lightningMoves`): the funding is "Sent over
Lightning", a refund "Lightning payment came back", a claim "Received over Lightning". The local send log
keeps the address typed (kind `lightning`) and is the fallback when the record is gone.

## Known limits

- **Refund and `recover` never ran with funds**: they follow the package's types and code. A payment and a claim did,
  in the browser: one merchant withdrew to the invoice of another (`e2e/lightning/lightning.spec.ts`).
- A reload with a swap in progress is not tested. By the code it resumes: this wallet keeps its contracts in
  IndexedDB, unlike the [pay page's](../checkout/lightning.md#known-limits).
- A swap lives in one browser; nothing is backed up, and the seed phrase does not bring it back.
- A Lightning address must allow requests from web pages (CORS); otherwise paste an invoice. Raw `lnurl1…`
  strings and BIP21 `lightning=` parameters are not read.
- Signing out does not warn about a payment in progress.
