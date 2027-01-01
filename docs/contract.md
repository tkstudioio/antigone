# The payment contract (cross-cutting)

Every payment is one Arkade covenant: a coin at a `PaymentOpen` address that the script, not the
gateway, decides how to spend (`release`, `claim`, `refund`, `partialRefund`, `dispute`, `bounce`, `renew`, `exit`),
and a `PaymentDisputed` address a `dispute` moves it to (`arbitrate`, `partialRefund`, `refund`,
`fallback`, `renew`, `exit`). `partialRefund` (both contracts) refunds part of the coin by agreement:
it needs the merchant's and the buyer's signatures; `release` needs the buyer's alone (see [Release](#release-buyer-and-operator-only)). The sources, functions, output layouts and transaction pictures are in
[`contracts/README.md`](../contracts/README.md); what the mutinynet spike measured (dust, exit delay,
batch lifetime, fees, renewal) is in [contract/spike-findings.md](contract/spike-findings.md).
The script is enforced by the **operator**, which runs it before it co-signs; Bitcoin checks only the
signatures ([below](#what-the-contract-cannot-enforce)).

## Code

| Piece                  | Path                                                                                                                                                                                               |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sources and artifacts  | `contracts/payment.ark`, `contracts/payment_disputed.ark`, `*.artifact.json`, `artifacts.generated.ts`                                                                                             |
| Contract versions      | `contracts/archive/<label>/` (frozen artifacts of every earlier version), `archive.generated.ts`, `src/lib/contract/versions.ts` (`CONTRACT_VERSIONS`, `findContractVersion`, `contractVersionOf`) |
| Parameters, validation | `src/lib/contract/params.ts` (`PaymentParams`, `validatePaymentParams`, `buildPaymentParams`, `BATCH_LIFETIME_SEC`)                                                                                |
| Fee arithmetic         | `src/lib/contract/fee.ts` (`computeFee`, `computeMaxRenewFee`, `RENEWALS`, `CONTRACT_DUST`, `isPayableAmount`)                                                                                     |
| Payment reference      | `src/lib/contract/payment-ref.ts` (`computePaymentRef`, `newPaymentId`)                                                                                                                            |
| Address derivation     | `src/lib/contract/derive.ts` (`deriveContract`, async; exactly what the SDK client derives; also every leaf)                                                                                       |
| Spend classification   | `src/lib/contract/classify.ts` (`classifySpend`, `renewalOf`, `buyerAmountOf`, `supportsPartialRefund`; see [lifecycle.md](lifecycle.md))                                                          |
| Spend builders         | `src/lib/contract/spend.ts` (`buildSpend`, `buildUnsignedTx`, `submitUnsigned`, release helpers; below)                                                                                            |
| Browser verification   | `src/lib/contract/verify.ts` (`verifyPaymentContract`, `verifyMerchantPayment`, `MISMATCH_LABELS`)                                                                                                 |
| Exchange rate check    | `src/lib/rate/check.ts` (`checkRate`), [below](#rate-check)                                                                                                                                        |
| Operator info          | `src/lib/ark/operator.ts` (`getOperatorInfo`, browser and server)                                                                                                                                  |
| Address helpers        | `src/lib/ark/address.ts` (`isArkadeAddress`, `isOnOperator`, `addressToScript`)                                                                                                                    |

None of these import `server-only`: the server builds a contract with them and the buyer's browser
checks it with the same code.

## Spend builders

`buildSpend(fn, { params, vtxo, at?, disputeScript?, split? })` (pure, synchronous) returns an
`UnsignedSpend` `{ fn, at, params, vtxo, outputs, merchantShare?, minRenewedValue? }`: the exact
payouts, in order, that `fn`'s script checks for a coin of value V (`vtxo.value`). The SDK appends
the extension output and the P2A anchor, so the transaction has payouts + 2 outputs, which each
function pins. A keyless spend built wrong is refused by the operator; a signed one would be
signed as built, so the builders throw `SpendRefusedError` wherever the script would refuse.
`CONTRACT_DUST` (`fee.ts`) is the contracts' own `DUST` constant (330), not the operator's dust;
an operator whose dust is above it is refused by `validatePaymentParams` (`operatorDust`). They
also refuse what the operator could not create even if the script allows it (an output below
dust).

| `fn`            | Coin at          | Payouts                                                                                                                    | Refused when                                                                                                                             |
| --------------- | ---------------- | -------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `claim`         | open             | surplus V − A > 330: `[merchant A − F, fee F, buyer V − A]`; otherwise `[merchant V − F, fee F]`                           | not funded                                                                                                                               |
| `release`       | open             | same as `claim` (signed by the buyer; legacy version: merchant and buyer)                                                  | not funded                                                                                                                               |
| `refund`        | open or disputed | `[buyer V]` (signed by the merchant)                                                                                       | —                                                                                                                                        |
| `dispute`       | open             | `[disputeScript V]` (signed by the buyer); `disputeScript` is the payment's stored one                                     | not funded; no `disputeScript`                                                                                                           |
| `bounce`        | open             | `[buyer V]`                                                                                                                | funded (it can only settle)                                                                                                              |
| `arbitrate`     | disputed         | `[merchant m, buyer V − F − m, fee F]`, a zero leg omitted; `merchantShare` = m (signed by the arbiter)                    | a share < 0, in (0, 330], or m > A − F unless the buyer gets 0 and V − A ≤ 330; both shares 0 (V = F: `[fee]` would be 3 outputs, not 4) |
| `partialRefund` | open or disputed | `[merchant m, buyer V − F − m, fee F]`, a zero leg omitted; `merchantShare` = m (signed by the merchant **and the buyer**) | the same as `arbitrate`                                                                                                                  |
| `fallback`      | disputed         | `[buyer V − F, fee F]`                                                                                                     | V − F < 330 (a buyer output below dust)                                                                                                  |
| `renew`         | open or disputed | `[the coin's script, V]`, `minRenewedValue` = V − `maxRenewFee`                                                            | no coin script                                                                                                                           |

A = `amount`, F = `fee`, funded = `amount − V ≤ 4 × maxRenewFee` (`isFundedValue`, the same
function the watcher uses). Time conditions (`claimAt`, `arbitrateBy`, the renewal window) are
left to the operator's clock. `renew` is an intent, not an Arkade transaction: with the pinned
SDK the renewed output is V (the SDK renews only when the operator charges nothing, R-P2-7);
the contract would accept down to `minRenewedValue`.

**Assembly** (`contractOf`, `spendBuilder`, `buildUnsignedTx(client, spend, artifacts?)`): the
spend's contract is derived on the `Arkade` client from the payment's parameters and its stored
artifacts (default: the bundled ones); the coin's script is required and must be that contract's
script (a coin without one is refused, so nothing is ever signed unchecked), and a `dispute`
must pay the disputed contract of the same parameters, or assembly throws. `buildUnsignedTx`
returns the unsigned Arkade transaction and its checkpoints for the signed paths. `offlineClient`
(`derive.ts`) builds one without contacting the operator (a coin with `sourceTx` needs no indexer).

**Keyless submission** (`submitUnsigned(spend, { client?, artifacts?, signal? })`, R4): only
`claim`, `bounce`, `fallback` and `renew`, from a client with no identity (`connectSpendClient`,
`Arkade.connect` against the operator). Arkade transactions go through `.send()`; `renew` registers
one intent for this coin alone (`arkade.renewProgramContractOutputs`). Returns `{ kind: "submitted",
txid }` or `{ kind: "duplicate", reason }` when the operator says the coin is already spent or gone,
or the same transaction was already submitted (`isDuplicateSpendError`; mutinynet
answers a resubmission with `INVALID_ARK_PSBT … duplicated offchain tx <txid>`). A coin the operator
says is **registered** (a renewal under way or abandoned) is not spent: every submitter that returns an
outcome (`submitUnsigned`, `submitRelease`, `submitDispute`, `submitArbitrate`), and `submitRefund`,
`cosignRelease` and `cosignPartialRefund`, throws `CoinBusyError` ("try again in a few minutes; if this lasts,
contact support"). `renew` too: such a coin is registered, not renewed. A renewal the
operator charges for throws `RenewFeeError` (nothing spent); anything else throws. The jobs' use (tick and renewal job) is
in [lifecycle.md](lifecycle.md#keyless-spends-srclibbackendmutations-spendsts).

<a id="release-buyer-and-operator-only"></a>

**Release (buyer and operator only).** `release` is signed by the buyer and the operator
(`checkMultisig([buyerPk, tweak(operator, release)], ...)`), so the leaf has one user key and the SDK's
`.send()` can sign it. The outputs are the ones `claim` pays after `claimAt`, fully fixed by the script, so a
merchant signature protected nothing; it only forced a relay (the buyer presigned, the gateway stored the
PSBTs, the merchant co-signed). The analysis is in
[contract/release-buyer-only-security.md](contract/release-buyer-only-security.md) (verdict: unchanged).
`submitRelease(client, spend, artifacts?)` (`spend.ts`) is `.send()` on a client with the buyer's identity,
like `submitDispute`; the merchant does nothing. The pay page no longer offers it ([checkout.md](checkout.md#after-payment)): the mobile app and the e2e script submit it. A coin the operator already
reports spent returns `duplicate`. Which contract versions have this leaf: [below](#contract-versions).

**Two-party release (legacy versions; `partialRefund` still works this way)** (R-P2-8; `.send()` refuses a leaf with two user keys): `buildUnsignedTx` →
each party `cosignInput0(arkTxPsbt, identity)` (base64 PSBT in, base64 out) →
`submitCosigned(arkProvider, signedArkTx, checkpoints)` → each party `cosignInput0` on every
returned checkpoint → `finalizeCosigned(arkProvider, arkTxid, checkpoints)`.

**One round per party** (R-P2-32, settled live in Task 2.10,
[spike-findings.md](contract/spike-findings.md#open-items-carried-into-phase-2)): the checkpoints
`build()` returns are the ones the operator returns (same txids), so each party signs them
**before** submission. `presignRelease(client, spend, signer)` → `SignedRelease { psbt, checkpoints }`
(the buyer, once). `cosignRelease(client, spend, buyerRelease, signer, buyerPk)` (the merchant):
rebuilds the release from `spend` (verified params + the coin as the indexer reports it), throws
`ReleaseMismatchError` unless the buyer's transaction and every checkpoint have this build's txids
(exactly the same inputs and outputs) and carry a signature by `buyerPk`; then signs **its own**
build, copies only the buyer's signatures into it, `submitTx`, adds both parties' signatures to the
operator's returned checkpoints and `finalizeTx`. Nobody signs a PSBT someone else assembled.
When the buyer's checkpoints spend another coin than this build's (the coin was renewed after the
buyer signed), the error is `ReleaseStaleCoinError` (a `ReleaseMismatchError`): "the coin changed
since the buyer signed (renewed); the buyer must sign again".

The two-party and one-round release above apply only to payments on a contract version whose `release` needs the merchant
too (`ContractVersion.buyerOnlyRelease` false): `presignRelease` / `cosignRelease` still work for them and
take the payment's artifacts (`options.artifacts`).

**Partial refund** (R-P2-32 again, with the roles swapped): the merchant decides the split and signs
**first**; the buyer completes it. A merchant-only split leaf would let a merchant "refund" 331 sats and
take the rest before `claimAt`, silently ending the buyer's right to dispute, so the buyer's signature on
the leaf is what "agreed with the customer" means on-chain. The release machinery is generalized, not
copied: `presignRelease` / `presignPartialRefund` are thin guards over one `presignTwoParty`, and
`cosignRelease` (the merchant; the buyer signed first) / `cosignPartialRefund` (the buyer; the merchant
signed first) over one `cosignTwoParty`. It rebuilds the spend from verified parameters and the coin the
indexer reports, requires the first party's transaction and every checkpoint to have this build's txids
and a signature by the first party's key, signs its **own** build, copies in only the first party's
signatures, submits and finalizes; nobody signs a PSBT someone else assembled. A mismatch throws
`ReleaseMismatchError` (`ReleaseStaleCoinError` when the coin changed: "the merchant must sign again").
The split is `computeVerdictSplit` (`src/lib/verdict.ts`), shared with the arbiter's verdict (the
merchant UI additionally requires a buyer refund above 0: a zero buyer leg would be a release), and
`sameOutputs` compares the reviewed payouts with the fresh build so a signature is refused when the coin
moved since the review. A signed half stays valid on the operator until the coin moves; it cannot be
withdrawn, only replaced by a new offer (a renewal, a dispute or a settlement makes it stale).
**Contract version:** `partialRefund` is a new leaf in both contracts, so artifacts (and every address)
changed; a payment created before keeps its stored artifacts and leaves, and
`supportsPartialRefund(contractLeaves)` (`classify.ts`) is false for it, so no offer is accepted
(`409`) and the merchant UI hides the action. (Payments created before `partialRefund` existed predate the
contract registry; their artifacts were never archived, so browsers cannot verify them. Every version from
`v1` on is in the registry, [Contract versions](#contract-versions).)

**Refund** (`submitRefund(client, spend)`): `.send()` on a client with the merchant's identity
(`connectSpendClient({ identity })`); the leaf has one user key.

**Arbitrate** (`submitArbitrate(client, spend)`): `.send()` on a client with the arbiter's identity; the
leaf needs the arbiter's and the operator's signatures. Refuses another function or a client without
an identity; a coin the operator reports already spent returns `duplicate` (like `submitDispute`).
The admin's browser builds `spend` from re-derived parameters and the coin read from the indexer
([admin.md](admin.md#verdict-split-signed-in-the-browser)). Exercised on mutinynet from
the admin's page by `e2e/dispute.spec.ts` ([testing.md](testing.md#paying)).

Live on mutinynet (Task 2.10, amount 700): one-round release with the app's `presignRelease` +
`cosignRelease` `4690fa64…8510`; `submitRefund` `f7ab37c7…01ed`.

Live on mutinynet (Task 2.9, amount 700, fee 330): `claim` `3255542a…45b0` (4 outputs: 370, 330,
extension, anchor), its resubmission a `duplicate`; `bounce` of 400 `470a8d95…d30b` (3 outputs),
its resubmission a `duplicate`; `renew` of a fresh coin (more than ~6 days left, 0.2 % charged)
refused with `RenewFeeError(2)`, nothing spent.

## What the contract cannot enforce

Which keys Bitcoin asks for, leaf by leaf (pinned by `src/lib/contract/leaves.test.ts` for every version).
Outputs, times and values are Arkade Script: the operator checks them, Bitcoin does not. The analysis, the
options and the live tests still to run are in the design note
[contract/next-version-design.md](contract/next-version-design.md).

| Leaf                                   | Signatures Bitcoin checks                                                  |
| -------------------------------------- | -------------------------------------------------------------------------- |
| `claim`, `bounce`, `fallback`, `renew` | the operator **alone**                                                     |
| `release`, `dispute`                   | buyer + operator (`release` of `v1`: merchant too)                         |
| `refund`                               | merchant + operator                                                        |
| `arbitrate`                            | arbiter + operator                                                         |
| `partialRefund`                        | merchant + buyer + operator                                                |
| `exit`                                 | merchant + buyer, `operatorExitDelay` after the coin is confirmed on-chain |

- **The operator is trusted with the funds**, not only with staying online. Whoever holds its signer key
  can spend any payment's coin through a keyless leaf, to any address, at any time. The exit leaf does not
  protect from it: it has a delay and the keyless leaves have none. The gateway's server has no
  such key. Settlement and renewal must work with nobody online, so the only contract change that would end this
  is a gateway co-signer on those leaves, at the cost of the rule that the server holds no key.
- **A coin can be put on-chain by anyone** who pays the fees (a unilateral exit): the transactions
  behind it are published, fully signed, by the operator's indexer. From then on the app and the operator's
  off-chain service cannot spend it, and only `exit` is left: **merchant and buyer together**. No `claim`, no `dispute`, no
  `arbitrate`, no `fallback`; the arbiter has no say, and either party can hold the other's money.
  (The operator's key could still take it through a keyless leaf, as above.)
  The app has no tool for `exit`: it takes both keys and a hand-made transaction. On a small payment
  the on-chain fees exceed the coin.
- **A registered renewal cannot be withdrawn.** `renew` accepts only `register` proofs, so the `delete`
  the SDK sends after a failed renewal should be refused. How long the coin then stays registered is unknown: the SDK
  says that "arkd never expires a queued intent on its own", our renewals carry no expiry (`expire_at: 0`) and the
  script pins no time. Since anyone can register a renewal in the last `renewalWindow` and abandon it, a coin is
  **possibly blocked until its batch is swept**, the buyer's `dispute` included. Not observed live: it is the first
  live test of the design note. Accepting `delete` with no key would be worse (anyone could cancel every renewal
  until the sweep); a `delete` signed by the buyer would free a blocked coin but let that party do the same.
- **Assets.** The script allows a spend that routes a coin's asset to one of its outputs, but the app's
  builders route none, so the SDK refuses to send it (flag `carries_asset`).

## Contract versions

A payment pins the compiler artifacts it was created with (`Payment.artifact` / `disputedArtifact`), and any
change to a `.ark` file moves every address. So every released version is kept: the frozen artifacts are in
`contracts/archive/<label>/` (bundled as `archive.generated.ts`) and `src/lib/contract/versions.ts` is the
registry (`CONTRACT_VERSIONS`: the archived versions, then `CURRENT_VERSION`), keyed by
`contractVersionOf(artifact, disputedArtifact)` = `sha256(sha256(artifact) ‖ sha256(disputedArtifact))`.

| Version   | `release` signed by         | Notes                                                              |
| --------- | --------------------------- | ------------------------------------------------------------------ |
| `v1`      | merchant + buyer + operator | payments created before the change: presign / co-sign relay        |
| `current` | buyer + operator            | what `registerBuyer` and `createPayment` use; the buyer submits it |

- **The server sends a label, never artifacts.** The checkout view, the merchant detail and the admin dispute
  detail carry `contractVersion` (the hash of the stored artifacts). The browser looks it up in its own bundled
  registry (`findContractVersion`) and derives the address with that version's artifacts
  (`deriveContract(params, operator, version)`); an unknown version is a `contractVersion` mismatch
  (blocked), a wrong label for the address a `address` mismatch. A server cannot make a browser derive with
  artifacts it chose; the worst it can do is register a new payment on an older version, whose contract is the
  previous (merchant-co-signed) one.
- **Every spend of a payment uses its version's artifacts.** `verifyPaymentContract`, `verifyMerchantPayment`
  and `verifyDisputeForArbiter` return the `version`; the hooks pass it to `submitRefund`, `submitDispute`,
  `submitRelease`, `submitArbitrate`, `submitUnsigned`, `presignRelease` / `cosignRelease` and
  `cosignPartialRefund` (`artifacts`). The server's keyless spends (tick, renewal job) use the payment's stored
  artifacts. Webhook verification (`verifyPaymentEvent`) accepts any known `contractVersion` and derives with it.
- **Capabilities are per version.** `ContractVersion.buyerOnlyRelease` says which release flow applies;
  `supportsPartialRefund(contractLeaves)` (stored leaves) says whether the payment has `partialRefund`.
- **New payments use the current version only.** `registerBuyer` refuses a payment whose artifacts are not the
  bundled current ones (409). `classifySpend` compares against the payment's stored leaves, so it recognises
  `release` on every version.
- **Payments older than `v1`** (created before `partialRefund` existed) are not in the registry: every browser
  blocks them as a `contractVersion` mismatch.
- **Checkouts still `created` on `v1` artifacts at deploy** get 409 at registration (not the current
  artifacts): the merchant reissues the payment link.
- **Changing a contract:** archive the committed artifacts first, see
  [`contracts/README.md`](../contracts/README.md). Tests fail if the registry and the archive drift.

## Parameters

Constructor order (Ruling R-P2-2), all baked into the script, so the address is unique to them:

| Parameter           | Meaning                                                          | Built by the server from                         |
| ------------------- | ---------------------------------------------------------------- | ------------------------------------------------ |
| `amount`            | sats the buyer pays                                              | the payment (`POST /api/v1/payments`)            |
| `fee`               | `max(dust, ceil(amount × feeBps / 10000))`                       | `feeBps` frozen at creation, operator dust       |
| `merchantPk`        | merchant key (33-byte hex)                                       | the payment's merchant                           |
| `buyerPk`           | buyer key                                                        | the buyer's registration                         |
| `arbiterPk`         | the arbiter (gateway owner) key                                  | `ADMIN_PUBKEY`                                   |
| `merchantScript`    | merchant payout script                                           | the merchant's signed payout action              |
| `buyerRefundScript` | buyer refund script                                              | the buyer's registration                         |
| `feeScript`         | gateway fee script                                               | the arbiter-signed fee action frozen at creation |
| `claimAt`           | unix s: `dispute` before, `claim` after                          | registration time + `DISPUTE_WINDOW_DAYS`        |
| `arbitrateBy`       | unix s: the arbiter's deadline                                   | `claimAt` + `ARBITRATION_DAYS`                   |
| `renewalWindow`     | seconds before batch expiry from which `renew` is allowed        | `RENEW_WINDOW_HOURS`                             |
| `maxRenewFee`       | sats one renewal may take: `ceil(amount × 0.2 %)`                | `computeMaxRenewFee(amount)`                     |
| `paymentRef`        | `sha256(merchantPk ‖ paymentId ‖ u16be len ‖ reference ‖ nonce)` | the payment's id, reference and 32-byte nonce    |

`validatePaymentParams(params, { dust, batchLifetimeSec })` enforces what the script does not bound
(formats, `fee ≥ dust`, `amount − 4·maxRenewFee − fee ≥ dust`, `0 < renewalWindow <
batchLifetimeSec`, `claimAt < arbitrateBy`, `maxRenewFee ≤ computeMaxRenewFee(amount)`, and the
operator's `dust ≤ 330`, the contracts' `DUST`, rule `operatorDust`). The batch
lifetime is the constant `BATCH_LIFETIME_SEC` (7 days, measured on mutinynet; the operator does not
report it). The server runs it in `buildPaymentParams`; the browser runs it again.

## How the buyer's browser verifies a contract

`verifyPaymentContract(input)` (async, never throws) returns `{ ok: true, params, address, derived,
displayName, feeBps }` or `{ ok: false, mismatches }`. Each check compares the server's value with a
source the server cannot forge. Any mismatch blocks the QR ([checkout.md](checkout.md)).

| Mismatch            | Check                                                                                                                                                                                                                                                | Independent source                                              |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `params`            | shape (`paymentParamsSchema`); nothing else is checked when it fails                                                                                                                                                                                 | —                                                               |
| (rule names)        | `validatePaymentParams` with the operator's dust and `BATCH_LIFETIME_SEC`                                                                                                                                                                            | the operator's own `GET /v1/info`, read by the browser          |
| `amount`            | `params.amount` = the amount the checkout shows                                                                                                                                                                                                      | what the buyer agreed to pay                                    |
| `buyerPk`           | = the key this browser derived                                                                                                                                                                                                                       | `pay:<id>` in `localStorage`                                    |
| `buyerRefundScript` | = script of the buyer key's own wallet address (`refundToBuyerKey`, `refundsToBuyerKey`); with an address the buyer entered, that one: as this browser kept it or, with the receipt code alone, as the buyer's key signed it (`signedRefundAddress`) | `pay:<id>`                                                      |
| `merchantPk`        | = the merchant this checkout shows (name, identicon)                                                                                                                                                                                                 | the page's merchant identity                                    |
| `merchantScript`    | payout action signed by `params.merchantPk` (`PUT /api/merchant/settings`), body exactly `{ displayName, payoutAddress }`, address on the operator's key, script = `params.merchantScript`                                                           | the merchant's Schnorr signature; the operator's `signerPubkey` |
| `arbiterPk`         | = the arbiter key **pinned in this browser** (`trustedArbiter`)                                                                                                                                                                                      | TOFU pin (`src/lib/arbiter-pin.ts`), set before the key is used |
| `arbiterParty`      | neither `merchantPk` nor `buyerPk` is the pinned arbiter key, in either parity: who judges must not be a party                                                                                                                                       | the pin                                                         |
| `feeScript`         | fee action signed by the **pinned** key (`PUT /api/admin/settings`), address on the operator's key, script = `params.feeScript`                                                                                                                      | the arbiter's signature; the pin; the operator's key            |
| `fee`               | = `computeFee(amount, feeBps, dust)`, `feeBps` from the signed fee body, dust from the operator                                                                                                                                                      | arbiter signature; operator info                                |
| `maxRenewFee`       | = `computeMaxRenewFee(amount)`                                                                                                                                                                                                                       | arithmetic                                                      |
| `renewalWindow`     | = `timing.renewalWindowSec` of `GET /api/public/config`                                                                                                                                                                                              | the gateway's published policy                                  |
| `claimAt`           | within `CLAIM_AT_TOLERANCE_SEC` (600 s) of `registeredAt + timing.disputeWindowSec`                                                                                                                                                                  | this browser's clock at registration (stored in `pay:<id>`)     |
| `arbitrateBy`       | = `claimAt + timing.arbitrationSec`                                                                                                                                                                                                                  | the published policy                                            |
| `paymentRef`        | recomputed from `(merchantPk, paymentId, reference, nonce)`                                                                                                                                                                                          | hashing                                                         |
| `operator`          | the server's address decodes on the operator's network with the operator's `signerPubkey`                                                                                                                                                            | the operator's own info                                         |
| `contractVersion`   | the payment's `contractVersion` is a version in this app's bundled registry ([above](#contract-versions))                                                                                                                                            | the registry (the server sends a label, never artifacts)        |
| `timing`            | dispute window, arbitration, renewal and pay window inside `TIMING_BOUNDS` ([below](#timing-bounds)), whatever the gateway publishes                                                                                                                 | constants bundled in this app                                   |
| `address`           | `deriveContract(params, operator, version)` (the payment's version's bundled artifacts, browser's operator info) = the server's address                                                                                                              | re-derivation in the browser                                    |

<a id="rate-check"></a>

## The exchange rate of a priced payment

A payment priced in a currency has the sats of its contract fixed from DIA's signed quotes
(`Payment.rate`, [data.md](data.md)). Both browsers check them with `checkRate`, **apart from the
contract**: a result of its own (`none` for a sats payment, `ok`, or `bad` with a reason), never one
more contract mismatch, because the rate says nothing about who the contract pays. It takes the
VERIFIED contract's parameters and never throws. Source, keys and limits: [checkout/rates.md](checkout/rates.md).

| Reason       | Check                                                                                                                                                                                                                                                                                                             |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `signature`  | `verifyRate`: exactly the quotes the currency needs, signed by a key **bundled in the app**, at most 120 s older and 30 s newer than `fixedAt`, not expired. A price without a readable rate is this too                                                                                                          |
| `time`       | `claimAt − fixedAt` inside the app's dispute-window bounds (test timing lifts them; it must still be above 0); for the buyer, also `fixedAt` within 600 s of the registration (`checkBuyerRate`): this browser's own record (`pay:<id>`), else the time the verified `claimAt` implies under the published window |
| `conversion` | the price converted at those quotes, rounded up to the sat, is exactly the contract's `amount`                                                                                                                                                                                                                    |

The price itself is held by the link's pin ([checkout.md](checkout.md#the-payment-link)).

- **Buyer** ([checkout.md](checkout.md)): a bad rate asks for no money (stage `blocked`, mismatch
  `rate`, in place of `pay` and `lightning-late`). Every stage with money in it is unchanged.
- **Merchant**: `useMerchantVerification` answers its result with `rateCheck` beside it (null until the
  contract is verified); a bad rate leaves it `verified`, so refund, claim and renewal stay.
- **Integrator**: `verifyPaymentEvent` runs it on a priced event, with no registration time, and throws on `bad`
  ([merchant/webhooks.md](merchant/webhooks.md#verify-an-event-verifypaymentevent)). Merchants copy the module, so
  it imports nothing heavy.

<a id="timing-bounds"></a>

**Timing bounds** (`src/lib/contract/timing.ts`). The published timing is the gateway's own word: one
that lies in `GET /api/public/config` **and** in the contract is consistent. So the bounds are
constants of the app: dispute window 1..14 days, arbitration 1..14 days, renewal window 12..72 hours,
pay window 2..60 minutes. A contract or a published value outside them is the `timing` mismatch for
the buyer and the merchant, and `verifyPaymentEvent` refuses it (arbitration and renewal window). The
server moves its environment values to the nearest bound and logs an error (`src/lib/config.ts`).
`NEXT_PUBLIC_ALLOW_TEST_TIMING=true` lifts them for the end-to-end scripts and local tests; a
production build (`NODE_ENV=production`) ignores it. The arbiter is not bound by them: money that is
already in a disputed contract must stay decidable. The merchant's check also bounds the contract's own
`claimAt` (`claimAtWithinBound`): at most the longest dispute window (plus 10 minutes) after now, and,
once the page has read when the money first reached the contract, after that moment
(`anchorVerification`); the value the gateway displays is no evidence of it.

A deployment that ran with windows outside these bounds finds the contracts registered then **blocked**
(`timing`) in the buyer's and the merchant's browsers and refused by `verifyPaymentEvent`: let them
settle before upgrading. The tick still claims, returns and renews them.

**Which coin** (`src/lib/contract/coins.ts`). The gateway's `coinOutpoint` can be stale or false, so
every browser reads the unspent coins at the scripts it derived (`readPaymentCoins`: not swept, not
past their expiry, no foreign asset) and uses the outpoint only as a hint (`pickPaymentCoin`): one
funded coin is taken whatever the hint says; among several the hint chooses, a false one is refused,
and with none the watcher's rule decides (`defaultCoin`: the oldest coin with the whole amount and at
least 12 h of life, else the oldest funded one, ties by outpoint). A coin that is not **funded** (short
of the amount by more than `4 × maxRenewFee`) is never taken, in either contract: anyone can send a few
hundred sats there. The same rule holds for a disputed coin, because `dispute` moves only a funded one
and renewals cost nothing today; should they ever take more than that budget from a coin already in
dispute, the arbiter's page would say that only smaller sums are there. The buyer's page falls back to
the watcher's rule instead of refusing (`receiptCoins`), so no hint can hide "Report a problem".

**What became of the coins** (`src/lib/contract/history.ts`). `readContractHistory` reads every coin
ever at the two scripts and the transactions that spent the funded ones, and names each one's fate with
the watcher's own code (`classifySpend`, `renewalOf`). A spend that cannot be read is `unknown` and
proves nothing. On it rest: `receivedState` (did the customer pay, and since when: a renewed coin counts
from its first one), `everFunded` (never ask for money again), `provesDispute` (is a dispute's contract
a real one), `pickExtraCoin` (a second coin is an extra only next to the payment's, or after one that
was released, claimed, refunded or decided), `disputeTxidOf` and `disputeEndOf` (how a dispute ended).

Notes:

- The arbiter is pinned **before** `/api/public/config`'s key is used to verify the fee action, and
  the fee action is verified against the pin, never against the key the server reports. A server
  that swaps the arbiter key and re-signs a fee address with its own key fails `arbiterPk` and
  `feeScript`.
- The derivation uses the artifacts bundled into the app (`artifacts.generated.ts` and the archived
  versions), not anything the server sends: the server names a version, the browser picks that version's own
  bundled artifacts, so it cannot hand the browser other contract code.
- The timing values are the gateway's own policy, so the browser can only check that the contract
  matches what is published and what the page shows (the dispute window in the summary, the
  `claimAt` date in the pay step), and that `claimAt` is anchored on its own registration time.
- **Pay page without a checkout record** (another device, a typed receipt code): there is no
  `registeredAt` of this browser, so the page verifies against `claimAt − disputeWindowSec` as
  the gateway reports it, which passes trivially. Before it shows a QR it therefore also requires
  `claimAt − disputeWindowSec ≥ now − payWindowSec − CLAIM_AT_TOLERANCE_SEC` (this browser's
  clock; `payWindowSec` is the published pay window): an unpaid contract was registered within it, so an
  older start means a shorter dispute window than published, and the pay step is blocked as a
  `claimAt` mismatch (the `pay-blocked` stage, [checkout.md](checkout.md#pay-from-another-device)). Signing on an
  existing coin is unchanged: the funds are already in that contract.
- **Trust limit (merchant identity):** the merchant's identity (`merchantPk`) reaches the buyer through the gateway.
  The browser checks that the payout address is signed by that key and that the page shows that
  key, but it cannot know by itself that the key is the shop's: a gateway serving a fake merchant
  with its own signed payout would pass this check. Two others cover it: the **link's pin**
  ([checkout.md](checkout.md#the-payment-link)) commits to the merchant key, the amount and the order when the link
  is made, and the **seal** of the row ([data.md](data.md#sealed-payments)) lets the server refuse a payment
  rewritten in its database. Without the pin the page does not take the payment. What is left: a server
  that was already compromised when it made the link. The merchant detects both (its dashboard and
  webhooks verify every contract against its own key).
- **The amount is server-sourced too**, with the same two checks. `expected.amount` is the amount the view reports
  (`view.amount`): the browser checks that the contract asks for exactly what the page shows the
  buyer, not that it is the merchant's price. A server could show and contract a different amount;
  the buyer sees it before paying, the merchant detects it (its own payment record and webhooks), and
  so does the buyer's browser, by the link's pin.
- **Rollback limit** (same as the merchant dashboard, [merchant.md](merchant.md)): a server can
  publish an **older** payout or fee action that was validly signed at the time. The funds still go
  to an address the merchant (or the arbiter) signed, but not necessarily the current one. (The fee
  action is deliberately the one frozen at the payment's creation, spec 6.)
