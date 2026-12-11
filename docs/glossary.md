# Glossary

Current Arkade terminology (operator, batch swap, Arkade address, Arkade transaction) and the
gateway's own terms.

| Term                     | Meaning                                                                                                                                                        |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Arkade                   | Bitcoin layer 2 of offchain coins (VTXOs) batched into onchain commitments by an operator.                                                                     |
| Operator                 | The Arkade server (`NEXT_PUBLIC_ARK_OPERATOR_URL`, mutinynet `https://mutinynet.arkade.sh`): co-signs spends, runs Arkade Script, runs batches, indexes coins. |
| Arkade address           | `tark1…` (mutinynet) / `ark1…`: the operator's key plus a Taproot output key.                                                                                  |
| Coin (VTXO)              | An offchain output at a script; has a value, a batch expiry, and is spent by an Arkade transaction or settled by a batch.                                      |
| Arkade transaction       | An offchain spend: the transaction plus its checkpoints, submitted (`submitTx`) and finalized (`finalizeTx`) with the operator.                                |
| Checkpoint               | The intermediate transaction between a coin and the Arkade transaction that spends it; each party of the coin's leaf signs it too.                             |
| Batch / commitment       | An onchain transaction that settles many coins; a renewal is an intent included in a batch.                                                                    |
| Batch expiry             | When a coin's batch can be swept by the operator (7 days on mutinynet); a coin must be renewed before it.                                                      |
| Batch swap               | Recovering a swept coin's value (not automated here).                                                                                                          |
| Arkade Script / covenant | Conditions on a spend's outputs, checked by the operator before it co-signs (`.ark` contracts compiled with `arkadec`).                                        |
| Payment contract         | `PaymentOpen` (+ `PaymentDisputed`): the covenant every payment's coin sits in ([contract.md](contract.md)).                                                   |
| `release`                | Merchant and buyer sign: merchant gets amount − fee, fee to the gateway, surplus above 330 to the buyer.                                                       |
| `claim`                  | The same outputs with no signature, after `claimAt` (the tick submits it).                                                                                     |
| `refund`                 | The merchant signs: the whole coin back to the buyer's refund script (open or disputed coin).                                                                  |
| `dispute`                | The buyer signs before `claimAt`: the whole coin into `PaymentDisputed`.                                                                                       |
| `arbitrate` / `fallback` | The arbiter splits a disputed coin before `arbitrateBy`; after it, `fallback` (no key) refunds the buyer minus the fee.                                        |
| `bounce`                 | No key: a coin that is not funded goes back to the buyer.                                                                                                      |
| `renew`                  | No key: the coin re-enters a new batch with the same script, in the last `renewalWindow` before its expiry.                                                    |
| Keyless spend            | `claim`, `bounce`, `fallback`, `renew`: anyone (the tick, the renewal job, a browser) may submit; the script fixes the outputs.                                |
| Funded                   | A coin short of `amount` by at most 4 × `maxRenewFee` (the renewal budget); the contract settles it rather than bouncing it.                                   |
| Paid / underpaid         | Paid: the first funded coin carries the whole amount. Underpaid: funded but short (flag `underpaid`).                                                          |
| Extra coin               | Another funded coin at a payment's address (e.g. a double payment).                                                                                            |
| `claimAt` (T)            | End of the dispute window: `dispute` before, `claim` after.                                                                                                    |
| `arbitrateBy` (T2)       | The arbiter's deadline; `fallback` after.                                                                                                                      |
| `paymentRef`             | Hash binding a contract to one payment (merchant, id, reference, nonce).                                                                                       |
| Watcher                  | `syncPayment`: reads the payment's coins from the indexer and moves its status ([lifecycle.md](lifecycle.md)).                                                 |
| Tick                     | `GET /api/internal/tick`, every 15 minutes: sync, expiry, webhooks, keyless spends. The renewal job (`/api/internal/renew`) renews.                            |
| Flag                     | A watcher alert on a payment (`underpaid`, `extra_coin`, `renew_overdue`, …, [lifecycle.md](lifecycle.md#flags)).                                              |
| Signed action            | A stored signed request (`SignedAction`): the evidence clients re-verify ([crypto.md](crypto.md)).                                                             |
| Arbiter pin              | The arbiter key a browser trusts on first sight (TOFU) and checks every fee settings action against.                                                           |
| Dispute chat             | The E2E encrypted text chat of a disputed payment between merchant, buyer and arbiter; every message is signed and chained ([crypto/chat.md](crypto/chat.md)). |
| Receipt link             | `/receipt/<id>#k=<buyer key>`: the buyer's only copy of its key; the fragment never reaches a server.                                                          |
| One-round release        | Each party signs the release and its checkpoints once, before submission (R-P2-32).                                                                            |
| Outbox                   | Webhook events written in the same transaction as the status change ([merchant/webhooks.md](merchant/webhooks.md)).                                            |
| Mutinynet                | The Bitcoin signet the gateway runs on today (mainnet later, behind config).                                                                                   |
