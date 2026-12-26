# Next contract version: design note

Date: 2026-12-27. Scope: the payment covenant (`contracts/payment.ark`, `contracts/payment_disputed.ark`)
and three findings of a security audit. **Nothing here was tested against the operator.** What is called
_checked offline_ was read in this repository or in the pinned SDK (`@arkade-os/sdk` 0.5.20), or run
against the compiled artifacts without a network. What the operator (`arkd`) does is only what the SDK's
code and comments say it does, and is listed under [Live tests](#live-tests-on-mutinynet).

SDK paths below are the package's own sources (`src/…`, shipped in its source maps).

## Verdict

| Finding                                   | True?                                                           | Contract change                                                                                             |
| ----------------------------------------- | --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| A. A unilateral exit kills the covenant   | True in effect, and wider than stated: anyone can start one     | Possible (the arbiter as tie-breaker), but it moves trust to the arbiter: **owner decision**, not made here |
| B. Keyless leaves need the operator alone | True, and it also empties the unilateral exit of its protection | None that fits the design. Disclose                                                                         |
| C. `renew` accepts `register` proofs only | True; the effect is a blocked coin, not a lost one              | None: allowing `delete` without a key is worse. Fix how the app reads the operator's answer                 |
| D. A coin with an Arkade asset            | The contract already allows a safe return                       | None: the builders do not route the asset                                                                   |

**No new contract version ships from this note.** The contract stays as it is (archive: `v1`; `current`
unchanged). One candidate is worked out below, compiled and checked offline, for the owner to accept or
reject.

## A. Unilateral exit

### What is true

1. **What is left after an unroll.** The only leaf without the operator's key is `exit`:
   `older(operatorExitDelay)` + merchant + buyer, on both contracts (`payment.ark`, `payment_disputed.ark`,
   function `exit`). Every other leaf still exists on-chain but needs an operator signature.
   Checked offline by decoding every leaf (`src/lib/contract/leaves.test.ts`).
2. **The app cannot spend an unrolled coin at all.** `isCoinSpent` counts it as spent, no builder makes an
   `exit` transaction (`FunctionName` in `spend.ts` excludes it), and the watcher stops at it
   (`mutations-sync.ts`, the final `break` of the walk). It raised no flag on a payment already `paid` when this
   was written; it now raises `unrolled` ([lifecycle.md](../lifecycle.md#flags)).
3. **Who can start it: anyone who can pay the on-chain fees.** `Unroll.Session.create` (`src/wallet/unroll.ts`)
   takes an outpoint, a fee bumper, an explorer and an indexer: no key of the coin. It asks the indexer
   for the coin's chain and for each transaction (`getVtxoChain`, `getVirtualTxs`: plain `GET`s, no
   credentials, `src/providers/indexer.ts`), finalizes what it gets and broadcasts it with a fee-paying child.
   The transactions the indexer returns are fully signed: our own recorded mutinynet spends
   (`__fixtures__/*.json`, PSBTs exactly as the indexer returned them) finalize as they are, with no
   key (checked offline). So merchant, buyer, operator, or a stranger who knows the outpoint. When: at any moment
   the coin is live, before or after a dispute.
4. **Who is hurt.** Both directions. A merchant can unroll before `claimAt` to take the dispute away
   from the buyer; a buyer can unroll to stop `claim`; a stranger can do it out of spite. Then neither
   party moves the coin without the other. Buyers have no account and normally never come back, so in
   practice **the merchant is the one left without the money**. After a dispute, `arbitrate` and
   `fallback` are gone too and the arbiter has no say.
5. **What limits it.** Cost: every transaction of the chain (batch tree, then two per Arkade hop) is
   paid by the attacker, who gains nothing directly. For small payments the exit costs more than the coin,
   and then the coin is lost to everyone: no contract can change that.

**The audit's "the leaves are gone" is not exact.** Since arkd 0.9.22 the operator can co-sign an
_on-chain_ spend of a contract coin after running its Arkade Script (`cosignOnchainTx`, `src/providers/ark.ts`;
`ArkadeTransactionBuilder.sendOnchain`, `src/arkade/contract.ts`). It does not rescue our contract today, for
three reasons read in the code:

- the output count: our functions pin payouts + 2 (extension and anchor); `buildOnchain` adds the
  extension but no anchor, so it makes payouts + 1;
- the fee: the payouts add up to the whole coin, so the transaction pays nothing and would need a
  package with a paying child, while the endpoint broadcasts one transaction;
- the window: the SDK's own check refuses a confirmed coin within 6 blocks (3,600 s) of exit maturity
  (`assertCosignable`, `src/contracts/onchainSpend.ts`), and mutinynet's exit delay is 2,048 s. A longer mainnet
  delay would leave a window.

### What is inherent

That a coin can be put on-chain by whoever pays, and that Bitcoin cannot check our output rules, is how
Arkade works. No leaf can prevent an unroll or enforce the split after one.

### Options

| Option                                                                                   | Gain                                                                            | Cost                                                                                                                                                          |
| ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A0. Keep, disclose, detect                                                               | nothing new to trust or to test                                                 | the hostage case stays; it needs a person                                                                                                                     |
| A1. Arbiter as tie-breaker: two more exit leaves, merchant + arbiter and buyer + arbiter | either party gets out with an honest arbiter, even when the other never returns | below                                                                                                                                                         |
| A2. One party alone after a longer delay (like `claim` / `fallback`)                     | works with nobody else                                                          | an owner of one key can try to take a coin back after it was settled; the delay must cover the dispute window, which the script cannot read on-chain          |
| A3. Let settlement functions pay an on-chain fee, so `cosignOnchainTx` can run them      | keeps the real rules after an unroll                                            | loosens the "nothing left for the submitter" invariant of the keyless paths; depends on operator behaviour nobody here has seen; useless on mutinynet's delay |

**A1, the candidate.** Added to both contracts, before `exit`:

```ark
  function exitMerchantArbiter(signature merchantSig, signature arbiterSig) tapscript {
    require(older(operatorExitDelay));
    require(checkMultisig([merchantPk, arbiterPk], [merchantSig, arbiterSig]));
  }

  function exitBuyerArbiter(signature buyerSig, signature arbiterSig) tapscript {
    require(older(operatorExitDelay));
    require(checkMultisig([buyerPk, arbiterPk], [buyerSig, arbiterSig]));
  }
```

Checked offline: it compiles with no diagnostics; each new leaf decodes as a plain CSV multisig of exactly
those two keys; every other leaf keeps its bytes except `dispute`, which embeds the new `PaymentDisputed`
script. It is made only of what Bitcoin enforces, and the SDK's own VHTLC already has several CSV leaves
(`src/script/vhtlc.ts`), so the operator will probably accept the tree. Probably is not proof.

Why it is **not a strict improvement**, and so is not implemented:

- **It widens the arbiter's power.** Today the arbiter can only split a coin the _buyer_ disputed, before
  `arbitrateBy`, to scripts fixed in the contract, at most `amount − fee` to the merchant. With A1 the
  arbiter and one party together can take a whole unrolled coin, to any address, with no dispute and no
  deadline. The arbiter is the gateway owner, and the project's first rule is "no trust in the gateway".
- **It weakens a finished payment.** Until its batch is renewed, a payout is an off-chain transaction on top
  of the old contract coin. Whoever satisfies that coin's exit leaf can unroll the _old_ coin and spend it
  after the delay, unless somebody (normally the operator) publishes the checkpoint in time. Today
  that needs the merchant _and_ the buyer, so neither can do it to the other (the operator can: finding B). With A1, buyer + arbiter
  could try it on a merchant already paid, and merchant + arbiter on a buyer already refunded. An
  ordinary Arkade payment has the same exposure to its sender, so this is a known kind of risk, but it is new here.
- **Its failure mode is worse than the problem.** `registerBuyer` uses the current version only. If the
  operator refused the new tree, every new payment would be a coin that cannot be settled.

Against that stands a real gain: today a stranger with some on-chain sats can freeze a merchant's money
for good. This is a choice between two trusts, and it belongs to the owner.

### Recommendation

A0 now: state it publicly, flag it in the watcher (done: `unrolled`), and treat A1 as an owner decision, to be shipped only after live tests 1 to 4.

## B. Keyless leaves

### What is true

On `claim`, `bounce`, `renew` (open) and `fallback`, `renew` (disputed) the leaf holds **one key: the
operator's, tweaked by the hash of the function's script**. Checked offline by decoding the leaves; the
recorded mutinynet `claim`, `bounce` and `fallback` spends carry exactly one signature. The tweak is public
(`src/arkade/tweak.ts`), so whoever holds the operator's signer key can compute the signing key. Bitcoin checks
only that signature: not the outputs, not `claimAt`, not the coin's value.

What the holder of the operator's key can do, by leaf:

| Leaf                                   | Alone                                                             | With one more key                                   |
| -------------------------------------- | ----------------------------------------------------------------- | --------------------------------------------------- |
| `claim`, `bounce`, `fallback`, `renew` | take the whole coin, to any address, at any time, on-chain or off | —                                                   |
| `release`, `dispute`                   | nothing                                                           | with the buyer: any outputs, ignoring the script    |
| `refund`                               | nothing                                                           | with the merchant: any outputs, ignoring the script |
| `arbitrate`                            | nothing                                                           | with the arbiter: any outputs, any time             |
| `partialRefund`                        | nothing                                                           | needs merchant and buyer                            |
| `exit`                                 | not a signer                                                      | —                                                   |

- One leaf is enough, so today **the operator alone can take any payment's coin**, and the signatures on
  the other leaves do not matter against it.
- **The unilateral exit does not protect from it.** The keyless leaves have no delay: on an unrolled coin the
  operator can spend at once, while `exit` waits for `older(operatorExitDelay)`.
- It is also able, like any Arkade operator, to refuse service, to refuse renewals and sweep the batch at
  expiry, and to run its clock early or late (`checkTime` is its own).
- It lasts a little beyond settlement: a payout rests on the old contract coin until its owner's wallet renews it
  into a new batch, so until then the operator could unroll that old coin and spend it through a keyless leaf.
- A thief of the gateway's server gets none of this: the server has no such key.

So the sentence "the script, not the gateway, decides" is right about the gateway, and needs its other half:
the script is enforced by the operator.

### Options

| Option                                                                      | Effect                                    | Why not                                                                                                                                                                                                                                             |
| --------------------------------------------------------------------------- | ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| B1. The beneficiary signs (`claim` merchant, `fallback` and `bounce` buyer) | the operator needs that party             | `renew` stays: a coin lives 7 days and its parties are offline, so somebody absent must be able to renew it. While one keyless leaf remains, nothing is gained. And the buyer's money after a silent arbiter would need the buyer to come back      |
| B2. A gateway key co-signs all four                                         | the operator and the gateway must collude | the server would hold a key without which money does not move: it breaks "the server holds no key", and gives a compromised gateway a veto over `claim`, `fallback` and renewal, so the coin is swept. It trades an operator risk for a gateway one |
| B3. Bitcoin timelocks (`after(claimAt)`) on `claim` / `fallback`            | those two leaves cannot be used early     | `bounce` and `renew` can be used at any time, so nothing is gained                                                                                                                                                                                  |
| B4. Disclose                                                                | honest                                    | —                                                                                                                                                                                                                                                   |

### Recommendation

B4. Not fixable by this contract without giving up unattended settlement and renewal, or the rule that the
server has no key. The public documentation must say that the operator is trusted with the funds,
not only with staying online.

## C. Renewal proofs

### What is true

- `renew` requires `tx.proof.field("type") == "register"`. The SDK signs a `delete` proof up front for
  every renewal, over the same coin and leaf, and sends it when the renewal fails or is aborted
  (`src/arkade/renew.ts`). The operator runs the covenant on it, so for our coins that `delete` must be refused.
  The SDK only logs a warning, whose text says what follows: "retries fail until arkd drops it".
- So a failed or aborted renewal (the job aborts at its deadline) leaves the coin **registered** until the operator
  drops the intent. During that time a new renewal is refused, and the operator has an error for a coin
  used while registered, `VTXO_ALREADY_REGISTERED`. Whether it applies it to `release`, `claim`, `refund` and
  `dispute`, and how long an abandoned intent lives, cannot be read here.
- Nothing is stolen: the output is pinned to the same script. The risks are time: a coin not renewed
  before its batch expiry, and a buyer kept from disputing. Renewal is keyless, so in the last
  `renewalWindow` **anyone** can register an intent and walk away, and again. With default settings that window
  (the last 24 h of a 7-day batch) falls just before `claimAt` (7 days after registration).
- **A bug on our side:** `isDuplicateSpendError` read "already registered" as "already spent". A `claim` or
  `fallback` refused for that reason was reported `duplicate`, a success that resets the failure count, so
  `spend_failing` never rose; a buyer reporting a problem was told that the payment had changed.

### Options

| Option                                        | Effect                                                                                                                                                                |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| C1. Accept `delete` with no key               | anyone could cancel every renewal, for ever, until the coin is swept. Strictly worse than a block that ends                                                           |
| C2. Accept `delete` signed by a party         | the renewal job has no key, so it helps nobody who renews; a party could cancel renewals to have the coin swept                                                       |
| C3. Pin `valid_at` / `expire_at` in `renew`   | would stop intents parked for later. How the script reads a numeric field was never measured, and a wrong guess makes every coin unrenewable. Not without live test 6 |
| C4. Keep, and report the block for what it is | fixes the wrong answer                                                                                                                                                |

### Recommendation

C4, implemented: a registered coin is **busy**, not spent. Outside `renew` the submitters throw
`CoinBusyError` ("being renewed, try again in a few minutes"), so the jobs count a failure and retry. For
`renew` it stays a duplicate: another renewal is already registered.

## D. Coins that carry an asset

The contract needs no change. An asset packet travels inside the same extension output, so a `claim` that
routes an asset to output 0 still has 4 outputs (checked offline by building one with `.withAsset`), and every output
is pinned, so a keyless submitter could only send the asset to the merchant, the buyer or the fee
address. `renew` already keeps assets. The refusal comes from the SDK (`.send()` throws when no route is given) and
from our builders, which give none. Refusing such coins in the script would only strand them.

A later change can route a coin's assets to output 0 in `spendBuilder`. It is not done here: the watcher and the jobs
hold such coins back on purpose, and the operator has never been seen to accept one of these spends (live test 7).

## Live tests on mutinynet

On test coins, with keys of all parties in hand. Tests 1 to 4 are required before any version with A1;
5 to 7 settle facts this note could only read.

1. **The operator accepts the new tree.** Build the candidate, fund one payment, then spend one coin through each
   function: `release`, `claim`, `refund`, `partialRefund`, `dispute`, `bounce`, `arbitrate`, `fallback`. Observe:
   each accepted, same outputs as today; `renew` in its window gives a new coin at the same script.
2. **Who can unroll.** From a wallet that is no party, run `Unroll.Session` on a payment's coin. Observe: the
   chain confirms, the indexer reports `isUnrolled`, and `claim` / `dispute` are refused.
3. **The new exits.** On that coin, sign with merchant + arbiter before the delay (refused: `non-BIP68-final`),
   then after 2,048 s from confirmation (accepted). Repeat with buyer + arbiter and merchant + buyer. One
   signature alone must be refused.
4. **A settled payment holds.** Release a payment, then unroll the _old_ contract coin. Observe who publishes
   the checkpoint, and after how long: it must be well inside the exit delay. Repeat with the payout renewed.
5. **An abandoned renewal.** In the renewal window register a `renew` intent and do not confirm it. Observe: the
   answer to `deleteIntent`; the exact error of `release`, `dispute`, `refund` and `claim` meanwhile; how long
   until a new renewal is accepted; whether repeated registrations can hold the coin until its expiry.
6. **Numeric proof fields.** In a throwaway contract compare `tx.proof.field("valid_at")` with `"0"`.
7. **Assets.** Fund a payment with a coin that carries an asset, `claim` it with the asset routed to output 0.
   Observe that it is accepted and the merchant's coin holds the asset.
8. **On-chain co-signing.** On an unrolled coin not yet confirmed, and on one just confirmed, try
   `sendOnchain` for a function. Record the refusal: it tells whether option A3 deserves a design.
