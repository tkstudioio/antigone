# Payment covenant

Every Antigone Pay payment is one coin at a `PaymentOpen` address ([`payment.ark`](payment.ark)).
The buyer funds it; the script decides who gets paid. `release`, `claim`, `refund` and `bounce` spend
it to its payees; `partialRefund` splits it between the merchant, the buyer and the fee once both sign.
`dispute` spends it into one new coin at a `PaymentDisputed` address
([`payment_disputed.ark`](payment_disputed.ark)), which only `arbitrate`, `partialRefund`, `refund`,
`fallback`, `renew` and `exit` spend. Nothing spends a `PaymentDisputed` coin back into `PaymentOpen`, and no
function continues either contract except `renew`, which moves the same coin into a new batch.

A direct send to either address is a second coin beside the payment. Each function spends exactly
one coin (`tx.numInputs == 1`) and is written against that coin's value, called V below
(`tx.input.current.value`). A coin is **funded** when it is short of `amount` by at most what
renewals may have taken out of it, `RENEWALS` (4) × `maxRenewFee`. A funded coin is settled
(`release`, `claim`) or disputed; a coin that is not funded is bounced. The two are exact
complements, so every coin is one or the other. An overpaid coin returns the surplus V − `amount` to
the buyer when it is above 330 sats (a surplus of 330 or less goes to the merchant); a coin short by
renewal fees pays the merchant less (the merchant bears renewal costs). The `.ark` files write these
formulas:

- funded: `amount − V ≤ RENEWALS × maxRenewFee`; bounce: not funded;
- settlement (`release`, `claim`), the merchant getting at least min(V, `amount`) − `fee`: when
  V − `amount` > 330, merchant ≥ `amount − fee`, fee ≥ `fee`, buyer ≥ V − `amount`; otherwise
  merchant ≥ V − `fee`, fee ≥ `fee`;
- arbitration and partial refund (one layout, `splitPayout` in both `.ark` files): merchant =
  `merchantShare` (0 or above 330, at most `amount − fee`, or V − `fee` when the buyer gets 0 and
  V − `amount` ≤ 330), buyer = V − `fee` − `merchantShare` (0 or above 330), fee ≥ `fee`; the arbiter
  picks `merchantShare` in `arbitrate`, the merchant in `partialRefund`, which the buyer must sign too;
- renewal, one coin per intent: the renewed output + `maxRenewFee` ≥ V.

**Output layout.** Every Arkade transaction carries the payouts, then the Arkade Script extension
output (`OP_RETURN`, value 0), then the P2A anchor (value 0), as measured on mutinynet. The functions
pin `tx.numOutputs` = payouts + 2. Offchain transactions cost 0 sats, so on the paths nobody signs
the payout minimums add up to V and no sat is left for whoever submits the transaction.

Compile with `pnpm contract:compile` (`@arkade-os/compiler` 0.1.1 through `@arkade-os/sdk/compiler`);
it writes [`payment.artifact.json`](payment.artifact.json) and
[`payment_disputed.artifact.json`](payment_disputed.artifact.json), loaded together with
`arkade.programFromArtifact(open, { contracts: [disputed] })`. `contracts/artifact.test.ts` checks
that the committed artifacts are what the sources compile to. It also writes
`artifacts.generated.ts` (the exact text of both files as string constants, no fs and no JSON import,
so server, serverless and browser share one source; stored in every payment and parsed by
`src/lib/contract/derive.ts`); the test fails if it drifts from the `.json` files.

**Contract versions (read before changing a `.ark` file).** A payment pins the artifacts it was created
with, and any change moves every address, so a released contract is never lost: **before** editing a
source, copy the committed `payment.artifact.json` and `payment_disputed.artifact.json` to
`archive/v<N+1>/`, add the version's release rule to `ARCHIVED_BUYER_ONLY_RELEASE`
(`src/lib/contract/versions.ts`), then edit and run `pnpm contract:compile` (it also writes
`archive.generated.ts`; a recompile of an unchanged contract keeps the committed bytes). The app bundles
every version (`CONTRACT_VERSIONS`, keyed by `contractVersionOf`) so browsers verify and spend a payment
with its own version's artifacts; new payments use only the current one. Versions: `v1` (`release` =
merchant + buyer + operator), current (`release` = buyer + operator). See
[../docs/contract.md](../docs/contract.md#contract-versions).

## Contracts

### PaymentOpen

```ark
contract PaymentOpen(int amount, int fee, pubkey merchantPk, pubkey buyerPk, pubkey arbiterPk,
  ScriptPubKey merchantScript, ScriptPubKey buyerRefundScript, ScriptPubKey feeScript,
  int claimAt, int arbitrateBy, int renewalWindow, int maxRenewFee, bytes32 paymentRef)
```

| Parameter           | Bound as                                                                                    |
| ------------------- | ------------------------------------------------------------------------------------------- |
| `amount`            | Sats the buyer pays. Short of it beyond the renewal budget the coin bounces.                |
| `fee`               | Sats the gateway owner earns on settlement, out of the merchant's amount.                   |
| `merchantPk`        | Signs `refund` alone; co-signs `partialRefund` and `exit`.                                  |
| `buyerPk`           | Signs `release` and `dispute` alone; co-signs `partialRefund` and `exit`.                   |
| `arbiterPk`         | Passed to `PaymentDisputed`, where it signs `arbitrate`.                                    |
| `merchantScript`    | The merchant's payout address (witness program and version).                                |
| `buyerRefundScript` | The buyer's refund address: refunds, bounces and the surplus.                               |
| `feeScript`         | The owner's fee address.                                                                    |
| `claimAt`           | T, Unix seconds on the operator's clock: `dispute` before it, `claim` after it.             |
| `arbitrateBy`       | T2, passed to `PaymentDisputed`.                                                            |
| `renewalWindow`     | Seconds before the coin's batch expiry from which `renew` is allowed.                       |
| `maxRenewFee`       | Sats one renewal may take out of the coin; `funded` tolerates `RENEWALS` (4) of them.       |
| `paymentRef`        | `sha256(merchantPk ‖ paymentId ‖ reference ‖ nonce)`: makes the address this payment's own. |

`dispute` pays the `PaymentDisputed` address of the same thirteen arguments, which the next coin
spends.

### PaymentDisputed

```ark
contract PaymentDisputed(int amount, int fee, pubkey merchantPk, pubkey buyerPk, pubkey arbiterPk,
  ScriptPubKey merchantScript, ScriptPubKey buyerRefundScript, ScriptPubKey feeScript,
  int claimAt, int arbitrateBy, int renewalWindow, int maxRenewFee, bytes32 paymentRef)
```

| Parameter           | Bound as                                                                               |
| ------------------- | -------------------------------------------------------------------------------------- |
| `amount`            | Bounds `merchantShare` to `amount − fee` (plus a surplus ≤ 330 when the buyer gets 0). |
| `fee`               | Sats `arbitrate` and `fallback` pay the owner.                                         |
| `merchantPk`        | Signs `refund`; co-signs `exit`.                                                       |
| `buyerPk`           | Co-signs `exit`.                                                                       |
| `arbiterPk`         | Signs `arbitrate`.                                                                     |
| `merchantScript`    | The merchant's payout address.                                                         |
| `buyerRefundScript` | The buyer's refund address.                                                            |
| `feeScript`         | The owner's fee address.                                                               |
| `claimAt`           | Not read (`@allow(unused-parameter)`): kept so both contracts take the same arguments. |
| `arbitrateBy`       | T2, Unix seconds: `arbitrate` before it, `fallback` after it.                          |
| `renewalWindow`     | Seconds before the coin's batch expiry from which `renew` is allowed.                  |
| `maxRenewFee`       | Sats one renewal may take out of the coin.                                             |
| `paymentRef`        | Same binding as in `PaymentOpen`.                                                      |

## Functions

A `require` checks the transaction. It does not identify who may move the coins.

Every function with Arkade Script and no replacing tapscript emits `<OPERATOR_KEY:fn>`
(`tweak(operator, fn)`), which the SDK expands to the server plus the function-tweaked emulator
until the stack supports a single operator key; on mutinynet the operator runs the Arkade Script
itself. The operator cosigns, and anyone who can build the transaction can pass the `require`s. A
same-name tapscript replaces that leaf and names the keys that must sign.

### PaymentOpen

**release**() `Arkade Script + Tapscript`

The settlement transaction, signed by the buyer alone (`buyerPk`, `tweak(operator, release)`): the
outputs are the very ones `claim` allows after T, so a merchant signature would protect nothing, only
veto the timing. The buyer's browser submits it straight to the operator and the merchant is paid with
no action. (Contract versions before this one, `archive/v1`, also needed `merchantPk`.)

- `tx.numInputs == 1`; `funded(value)`: `amount - value <= RENEWALS * maxRenewFee`
- `tx.outputs[0].script == merchantScript`; `tx.outputs[1].script == feeScript`,
  `tx.outputs[1].value >= fee`
- surplus V − `amount` > 330: `tx.numOutputs == 5`, `tx.outputs[0].value >= amount - fee`,
  `tx.outputs[2].script == buyerRefundScript`, `tx.outputs[2].value >= surplus`
- otherwise (surplus at or below 330, or a coin short by renewal fees): `tx.numOutputs == 4`,
  `tx.outputs[0].value >= value - fee`

**claim**() `Arkade Script`

The same settlement after T. No person signs: the leaf is `<OPERATOR_KEY:claim>`, and the gateway's
cron (or anyone) submits it.

- `checkTime(claimAt)`, then the checks of `release`

**refund**() `Arkade Script + Tapscript`

The whole coin back to the buyer, no fee, signed by the merchant (`merchantPk`,
`tweak(operator, refund)`).

- `sha256(paymentRef) != paymentRef` (always true: it puts `paymentRef` in the script)
- `tx.numInputs == 1`, `tx.numOutputs == 3`
- `tx.outputs[0].script == buyerRefundScript`, `tx.outputs[0].value >= tx.input.current.value`

**partialRefund**(merchantShare) `Arkade Script + Tapscript`

The merchant and the buyer agree on a partial refund: the merchant chooses `merchantShare`, the
buyer gets the rest after the fee. Signed by both (`merchantPk`, `buyerPk`,
`tweak(operator, partialRefund)`): a merchant-only split path would let the merchant take the coin
before the buyer could dispute, so the buyer's signature is the agreement. `merchantShare` is a
witness argument. No deadline. The checks and layouts are `PaymentDisputed.arbitrate`'s.

- `tx.numInputs == 1`; `buyerShare = value - fee - merchantShare`;
  `merchantShare >= 0 && buyerShare >= 0`
- `merchantShare <= amount - fee || (buyerShare == 0 && value - amount <= 330)`
- `merchantShare == 0 || merchantShare > 330`; `buyerShare == 0 || buyerShare > 330`
- `merchantShare == 0`: `tx.numOutputs == 4`, out 0 `buyerRefundScript` `== buyerShare`, out 1
  `feeScript` `>= fee`
- `buyerShare == 0`: `tx.numOutputs == 4`, out 0 `merchantScript` `== merchantShare`, out 1
  `feeScript` `>= fee`
- otherwise: `tx.numOutputs == 5`, out 0 `merchantScript` `== merchantShare`, out 1
  `buyerRefundScript` `== buyerShare`, out 2 `feeScript` `>= fee`

**dispute**() `Arkade Script + Tapscript`

Freezes the payment into `PaymentDisputed`, signed by the buyer (`buyerPk`, `tweak(operator, dispute)`).

- `tx.numInputs == 1`, `tx.numOutputs == 3`
- `!checkTime(claimAt)` (before T); `funded(value)`
- `tx.outputs[0].script == new PaymentDisputed(...)` with every constructor argument,
  `tx.outputs[0].value >= value`

**bounce**() `Arkade Script`

Returns a coin that is not funded. No person signs (`<OPERATOR_KEY:bounce>`); the cron submits it.

- `!funded(tx.input.current.value)`: the exact complement of the settlement's check
- `tx.numInputs == 1`, `tx.numOutputs == 3`
- `tx.outputs[0].script == buyerRefundScript`, `tx.outputs[0].value >= tx.input.current.value`

**renew**() `Arkade Script`

Moves the coin into a new batch. No person signs (`<OPERATOR_KEY:renew>`): anyone registers the
intent with `arkade.renewProgramContractOutputs`, and the operator checks the script against the
intent's proof, so an Arkade transaction cannot spend this path.

- `checkTime(this.expiry - renewalWindow)`
- `tx.proof.field("type") == "register"`, `tx.proof.field("onchain_output_indexes") == "[]"`
- `tx.numInputs == 2` (the proof's message input and this coin), `tx.numOutputs == 2` (the renewed
  output and the extension output): one contract coin per intent, so the submitter has no output
  of its own and the value the renewed output lacks can only be the operator's intent fee
- `tx.outputs[renewed].value + maxRenewFee >= tx.input.current.value`, with
  `renewed = this.activeInputIndex - 1`
- `this.tunnel(renewed, {script: true, value: false, assets: true})`: the same script

**exit** `Tapscript only`

The unilateral exit: `older(operatorExitDelay)`, then the merchant and the buyer sign
(`checkMultisig([merchantPk, buyerPk], ...)`). The outputs are whatever they sign; the fee is not
enforced.

### PaymentDisputed

**arbitrate**(merchantShare) `Arkade Script + Tapscript`

The arbiter's verdict, signed by the arbiter (`arbiterPk`, `tweak(operator, arbitrate)`).
`merchantShare` is a witness argument the arbiter chooses.

- `tx.numInputs == 1`; `!checkTime(arbitrateBy)` (before T2)
- `buyerShare = value - fee - merchantShare`; `merchantShare >= 0 && buyerShare >= 0`
- `merchantShare <= amount - fee || (buyerShare == 0 && value - amount <= 330)`: the surplus is the
  buyer's, except that a surplus of 330 or less folds into a merchant who gets everything, as
  `PaymentOpen`'s settlement folds it
- `merchantShare == 0 || merchantShare > 330`; `buyerShare == 0 || buyerShare > 330`
- `merchantShare == 0`: `tx.numOutputs == 4`, out 0 `buyerRefundScript` `== buyerShare`, out 1
  `feeScript` `>= fee`
- `buyerShare == 0`: `tx.numOutputs == 4`, out 0 `merchantScript` `== merchantShare`, out 1
  `feeScript` `>= fee`
- otherwise: `tx.numOutputs == 5`, out 0 `merchantScript` `== merchantShare`, out 1
  `buyerRefundScript` `== buyerShare`, out 2 `feeScript` `>= fee`

**partialRefund**(merchantShare) `Arkade Script + Tapscript`

The merchant and the buyer settle the dispute between themselves, without the arbiter: the same
function as `PaymentOpen.partialRefund` on the disputed coin, signed by both. No deadline, so it also
works after T2 while nobody has spent the coin.

**refund**() `Arkade Script + Tapscript`

The merchant concedes, signed by the merchant. The same checks as `PaymentOpen.refund`.

**fallback**() `Arkade Script`

The arbiter stayed silent past T2. No person signs (`<OPERATOR_KEY:fallback>`); the cron submits it.

- `tx.numInputs == 1`, `tx.numOutputs == 4`; `checkTime(arbitrateBy)`
- `tx.outputs[0].script == buyerRefundScript`, `tx.outputs[0].value >= value - fee`
- `tx.outputs[1].script == feeScript`, `tx.outputs[1].value >= fee`

**renew**() `Arkade Script`

The same function as `PaymentOpen.renew`.

**exit** `Tapscript only`

The same leaf as `PaymentOpen.exit`.

Enforced: one coin per spend; the exact output count; every payout's script and minimum value; the
fee on every settlement and arbitration; every coin either settles or bounces, never both; T and T2
on the operator's clock; renewal only near expiry, one coin per intent, to the same script, within
`maxRenewFee`.

Not claimed: the operator's honesty (it is what runs these checks: Bitcoin sees only signatures, and on
`claim`, `bounce`, `fallback` and `renew` the operator's is the only one), its liveness and clock (it can accept
`claim` or `fallback` early); any check on a coin put on-chain, where only `exit` is left; withdrawing a registered
renewal (`renew` accepts no `delete` proof); the
arbiter's honesty within the split; the operator's intent fee, up to `maxRenewFee` per renewal (the
renewal pins its outputs, so no one else can take that slack, but the operator sets its own fee
within the cap); renewing many payments in one intent (each needs its own); a coin renewed for a fee more than `RENEWALS` times (it then
bounces); that the buyer paid the full `amount` (a coin short by up to `RENEWALS × maxRenewFee`
settles, so the server marks a payment paid only when its coin carries the whole `amount` and flags
a shorter one `underpaid`, docs/lifecycle.md);
the outputs of `exit`.

## Transactions

### Funding

The buyer pays `amount` to the `PaymentOpen` address from their own coins. No contract function
runs. Change goes back to the buyer.

```mermaid
flowchart LR
  subgraph IN["Inputs"]
    direction TB
    I0["in 0… · the buyer's coins"]
  end
  TX(("Pay"))
  subgraph OUT["Outputs"]
    direction TB
    O0(["out 0 · the payment<br/>PaymentOpen · V"])
    O1["out 1 · change<br/>when there is any"]
  end
  I0 --> TX
  TX --> O0
  TX --> O1

  classDef default fill:#ffffff,stroke:#d4d4d4,color:#171717,stroke-width:1px
  classDef entry fill:#f45d3c,stroke:#f45d3c,color:#ffffff,stroke-width:1px
  classDef muted fill:#f5f5f4,stroke:#a8a29e,color:#171717,stroke-width:1px
  classDef accent fill:#3d1a9b,stroke:#3d1a9b,color:#ffffff,stroke-width:1px
  class I0 entry
  class O1 muted
  class O0 accent
  linkStyle default stroke:#737373,stroke-width:1px
```

### Release

`PaymentOpen.release` spends a funded payment, signed by the buyer (and the operator). The picture is
an overpaid coin: the merchant gets `amount − fee`, the owner `fee`, the buyer a surplus above 330.
With a surplus of 330 or less, or a coin short of `amount` by renewal fees, output 2 is absent and
output 0 is ≥ V − `fee` (4 outputs, as in Claim).

```mermaid
flowchart LR
  subgraph IN["Inputs"]
    direction TB
    I0(["in 0 · the payment<br/>PaymentOpen.release"])
  end
  TX(("Release<br/>tx.numOutputs == 5"))
  subgraph OUT["Outputs"]
    direction TB
    O0(["out 0 · merchantScript<br/>≥ amount − fee"])
    O1(["out 1 · feeScript<br/>≥ fee"])
    O2(["out 2 · buyerRefundScript<br/>≥ V − amount, when above 330"])
    O3["out 3 · extension<br/>OP_RETURN · 0"]
    O4["out 4 · anchor<br/>P2A · 0"]
  end
  I0 --> TX
  TX --> O0
  TX --> O1
  TX --> O2
  TX --> O3
  TX --> O4
  I0 -. "release checks<br/>script + value" .-> O0
  I0 -. "release checks<br/>script + value" .-> O1
  I0 -. "release checks<br/>script + value" .-> O2

  classDef default fill:#ffffff,stroke:#d4d4d4,color:#171717,stroke-width:1px
  classDef entry fill:#f45d3c,stroke:#f45d3c,color:#ffffff,stroke-width:1px
  classDef muted fill:#f5f5f4,stroke:#a8a29e,color:#171717,stroke-width:1px
  classDef accent fill:#3d1a9b,stroke:#3d1a9b,color:#ffffff,stroke-width:1px
  class I0 entry
  class O3,O4 muted
  class O0,O1,O2 accent
  linkStyle default stroke:#737373,stroke-width:1px
```

### Claim

After T, `PaymentOpen.claim` spends a funded payment with the outputs of `release`. Nobody signs;
the gateway's cron submits it. The picture is a coin of at most `amount` + 330, including one short
of `amount` by up to `RENEWALS × maxRenewFee` (4 outputs); a coin overpaid by more than 330 adds the
buyer's surplus output as in Release.

```mermaid
flowchart LR
  subgraph IN["Inputs"]
    direction TB
    I0(["in 0 · a funded payment<br/>PaymentOpen.claim · after claimAt"])
  end
  TX(("Claim<br/>tx.numOutputs == 4"))
  subgraph OUT["Outputs"]
    direction TB
    O0(["out 0 · merchantScript<br/>≥ V − fee"])
    O1(["out 1 · feeScript<br/>≥ fee"])
    O2["out 2 · extension<br/>OP_RETURN · 0"]
    O3["out 3 · anchor<br/>P2A · 0"]
  end
  I0 --> TX
  TX --> O0
  TX --> O1
  TX --> O2
  TX --> O3
  I0 -. "claim checks<br/>script + value" .-> O0
  I0 -. "claim checks<br/>script + value" .-> O1

  classDef default fill:#ffffff,stroke:#d4d4d4,color:#171717,stroke-width:1px
  classDef entry fill:#f45d3c,stroke:#f45d3c,color:#ffffff,stroke-width:1px
  classDef muted fill:#f5f5f4,stroke:#a8a29e,color:#171717,stroke-width:1px
  classDef accent fill:#3d1a9b,stroke:#3d1a9b,color:#ffffff,stroke-width:1px
  class I0 entry
  class O2,O3 muted
  class O0,O1 accent
  linkStyle default stroke:#737373,stroke-width:1px
```

### Refund

`PaymentOpen.refund` returns the whole coin to the buyer, signed by the merchant. No fee.
`PaymentDisputed.refund` is the same transaction on a disputed coin.

```mermaid
flowchart LR
  subgraph IN["Inputs"]
    direction TB
    I0(["in 0 · the payment<br/>PaymentOpen.refund"])
  end
  TX(("Refund<br/>tx.numOutputs == 3"))
  subgraph OUT["Outputs"]
    direction TB
    O0(["out 0 · buyerRefundScript<br/>≥ V"])
    O1["out 1 · extension<br/>OP_RETURN · 0"]
    O2["out 2 · anchor<br/>P2A · 0"]
  end
  I0 --> TX
  TX --> O0
  TX --> O1
  TX --> O2
  I0 -. "refund checks<br/>script + value" .-> O0

  classDef default fill:#ffffff,stroke:#d4d4d4,color:#171717,stroke-width:1px
  classDef entry fill:#f45d3c,stroke:#f45d3c,color:#ffffff,stroke-width:1px
  classDef muted fill:#f5f5f4,stroke:#a8a29e,color:#171717,stroke-width:1px
  classDef accent fill:#3d1a9b,stroke:#3d1a9b,color:#ffffff,stroke-width:1px
  class I0 entry
  class O1,O2 muted
  class O0 accent
  linkStyle default stroke:#737373,stroke-width:1px
```

### Bounce

A coin that is not funded, short of `amount` by more than `RENEWALS × maxRenewFee` (an
underpayment, or one part of a split payment), goes back to the buyer. `PaymentOpen.bounce` spends
it; nobody signs, the cron submits it. A funded coin is refused here, so it can only settle.

```mermaid
flowchart LR
  subgraph IN["Inputs"]
    direction TB
    I0(["in 0 · a coin not funded<br/>PaymentOpen.bounce"])
  end
  TX(("Bounce<br/>tx.numOutputs == 3"))
  subgraph OUT["Outputs"]
    direction TB
    O0(["out 0 · buyerRefundScript<br/>≥ V"])
    O1["out 1 · extension<br/>OP_RETURN · 0"]
    O2["out 2 · anchor<br/>P2A · 0"]
  end
  I0 --> TX
  TX --> O0
  TX --> O1
  TX --> O2
  I0 -. "bounce checks<br/>script + value" .-> O0

  classDef default fill:#ffffff,stroke:#d4d4d4,color:#171717,stroke-width:1px
  classDef entry fill:#f45d3c,stroke:#f45d3c,color:#ffffff,stroke-width:1px
  classDef muted fill:#f5f5f4,stroke:#a8a29e,color:#171717,stroke-width:1px
  classDef accent fill:#3d1a9b,stroke:#3d1a9b,color:#ffffff,stroke-width:1px
  class I0 entry
  class O1,O2 muted
  class O0 accent
  linkStyle default stroke:#737373,stroke-width:1px
```

### Dispute

Before T, `PaymentOpen.dispute` moves a funded coin, whole, to the `PaymentDisputed` address of the
same arguments, signed by the buyer. The new coin is what Arbitrate, Refund and Fallback spend.

```mermaid
flowchart LR
  subgraph IN["Inputs"]
    direction TB
    I0(["in 0 · the payment<br/>PaymentOpen.dispute · before claimAt"])
  end
  TX(("Dispute<br/>tx.numOutputs == 3"))
  subgraph OUT["Outputs"]
    direction TB
    O0(["out 0 · new PaymentDisputed(...)<br/>≥ V"])
    O1["out 1 · extension<br/>OP_RETURN · 0"]
    O2["out 2 · anchor<br/>P2A · 0"]
  end
  I0 --> TX
  TX --> O0
  TX --> O1
  TX --> O2
  I0 -. "dispute checks<br/>script + value" .-> O0

  classDef default fill:#ffffff,stroke:#d4d4d4,color:#171717,stroke-width:1px
  classDef entry fill:#f45d3c,stroke:#f45d3c,color:#ffffff,stroke-width:1px
  classDef muted fill:#f5f5f4,stroke:#a8a29e,color:#171717,stroke-width:1px
  classDef accent fill:#3d1a9b,stroke:#3d1a9b,color:#ffffff,stroke-width:1px
  class I0 entry
  class O1,O2 muted
  class O0 accent
  linkStyle default stroke:#737373,stroke-width:1px
```

### Arbitrate

Before T2, `PaymentDisputed.arbitrate` splits the disputed coin, signed by the arbiter. The picture
is the three-way split; with `merchantShare == 0` the layout is `[buyer, fee]`, with a buyer share
of 0 it is `[merchant, fee]` (4 outputs each). A merchant who wins everything on a coin overpaid by
330 or less takes the surplus too (`merchantShare` = V − `fee`), as a claim would pay it.

```mermaid
flowchart LR
  subgraph IN["Inputs"]
    direction TB
    I0(["in 0 · the disputed coin<br/>PaymentDisputed.arbitrate · before arbitrateBy"])
  end
  TX(("Arbitrate<br/>tx.numOutputs == 5"))
  subgraph OUT["Outputs"]
    direction TB
    O0(["out 0 · merchantScript<br/>== merchantShare"])
    O1(["out 1 · buyerRefundScript<br/>== V − fee − merchantShare"])
    O2(["out 2 · feeScript<br/>≥ fee"])
    O3["out 3 · extension<br/>OP_RETURN · 0"]
    O4["out 4 · anchor<br/>P2A · 0"]
  end
  I0 --> TX
  TX --> O0
  TX --> O1
  TX --> O2
  TX --> O3
  TX --> O4
  I0 -. "arbitrate checks<br/>script + value" .-> O0
  I0 -. "arbitrate checks<br/>script + value" .-> O1
  I0 -. "arbitrate checks<br/>script + value" .-> O2

  classDef default fill:#ffffff,stroke:#d4d4d4,color:#171717,stroke-width:1px
  classDef entry fill:#f45d3c,stroke:#f45d3c,color:#ffffff,stroke-width:1px
  classDef muted fill:#f5f5f4,stroke:#a8a29e,color:#171717,stroke-width:1px
  classDef accent fill:#3d1a9b,stroke:#3d1a9b,color:#ffffff,stroke-width:1px
  class I0 entry
  class O3,O4 muted
  class O0,O1,O2 accent
  linkStyle default stroke:#737373,stroke-width:1px
```

### Partial refund

`PaymentOpen.partialRefund` splits a coin the merchant and the buyer agreed on, signed by both;
`PaymentDisputed.partialRefund` is the same transaction on a disputed coin, settling the dispute
without the arbiter. The merchant picks `merchantShare`, the buyer gets the rest after the fee. The
layouts are Arbitrate's (with a zero share, `[buyer, fee]` or `[merchant, fee]`, 4 outputs). The
merchant signs first and the buyer completes it, so the buyer reviews the exact outputs.

```mermaid
flowchart LR
  subgraph IN["Inputs"]
    direction TB
    I0(["in 0 · the payment or the disputed coin<br/>partialRefund · signed by merchant and buyer"])
  end
  TX(("Partial refund<br/>tx.numOutputs == 5"))
  subgraph OUT["Outputs"]
    direction TB
    O0(["out 0 · merchantScript<br/>== merchantShare"])
    O1(["out 1 · buyerRefundScript<br/>== V − fee − merchantShare"])
    O2(["out 2 · feeScript<br/>≥ fee"])
    O3["out 3 · extension<br/>OP_RETURN · 0"]
    O4["out 4 · anchor<br/>P2A · 0"]
  end
  I0 --> TX
  TX --> O0
  TX --> O1
  TX --> O2
  TX --> O3
  TX --> O4
  I0 -. "partialRefund checks<br/>script + value" .-> O0
  I0 -. "partialRefund checks<br/>script + value" .-> O1
  I0 -. "partialRefund checks<br/>script + value" .-> O2

  classDef default fill:#ffffff,stroke:#d4d4d4,color:#171717,stroke-width:1px
  classDef entry fill:#f45d3c,stroke:#f45d3c,color:#ffffff,stroke-width:1px
  classDef muted fill:#f5f5f4,stroke:#a8a29e,color:#171717,stroke-width:1px
  classDef accent fill:#3d1a9b,stroke:#3d1a9b,color:#ffffff,stroke-width:1px
  class I0 entry
  class O3,O4 muted
  class O0,O1,O2 accent
  linkStyle default stroke:#737373,stroke-width:1px
```

### Fallback

After T2 with no verdict, `PaymentDisputed.fallback` refunds the buyer all but the fee. Nobody
signs; the cron submits it.

```mermaid
flowchart LR
  subgraph IN["Inputs"]
    direction TB
    I0(["in 0 · the disputed coin<br/>PaymentDisputed.fallback · after arbitrateBy"])
  end
  TX(("Fallback<br/>tx.numOutputs == 4"))
  subgraph OUT["Outputs"]
    direction TB
    O0(["out 0 · buyerRefundScript<br/>≥ V − fee"])
    O1(["out 1 · feeScript<br/>≥ fee"])
    O2["out 2 · extension<br/>OP_RETURN · 0"]
    O3["out 3 · anchor<br/>P2A · 0"]
  end
  I0 --> TX
  TX --> O0
  TX --> O1
  TX --> O2
  TX --> O3
  I0 -. "fallback checks<br/>script + value" .-> O0
  I0 -. "fallback checks<br/>script + value" .-> O1

  classDef default fill:#ffffff,stroke:#d4d4d4,color:#171717,stroke-width:1px
  classDef entry fill:#f45d3c,stroke:#f45d3c,color:#ffffff,stroke-width:1px
  classDef muted fill:#f5f5f4,stroke:#a8a29e,color:#171717,stroke-width:1px
  classDef accent fill:#3d1a9b,stroke:#3d1a9b,color:#ffffff,stroke-width:1px
  class I0 entry
  class O2,O3 muted
  class O0,O1 accent
  linkStyle default stroke:#737373,stroke-width:1px
```

### Renew

In the last `renewalWindow` before its batch expires, the coin (open or disputed) is registered in
a batch swap with `renew`. This is an intent, not an Arkade transaction, and it renews this coin
alone: the intent's proof has the message input (in 0) and the coin (in 1), then the renewed coin
(out 0) and the extension output carrying the Arkade Script packet (out 1, value 0); there is no
anchor. Nobody signs; the gateway's tick, the merchant's dashboard or the pay page submits it.
The sats the renewed coin lacks are the operator's intent fee, at most `maxRenewFee`.

```mermaid
flowchart LR
  subgraph IN["Inputs"]
    direction TB
    I0["in 0 · the proof's message input"]
    I1(["in 1 · the coin<br/>PaymentOpen.renew or PaymentDisputed.renew"])
  end
  TX(("Renew<br/>tx.numOutputs == 2"))
  subgraph OUT["Outputs"]
    direction TB
    O0(["out 0 · the same script<br/>≥ V − maxRenewFee"])
    O1["out 1 · extension<br/>OP_RETURN · 0"]
  end
  I0 --> TX
  I1 --> TX
  TX --> O0
  TX --> O1
  I1 -. "renew checks<br/>this.tunnel(renewed, script)" .-> O0

  classDef default fill:#ffffff,stroke:#d4d4d4,color:#171717,stroke-width:1px
  classDef entry fill:#f45d3c,stroke:#f45d3c,color:#ffffff,stroke-width:1px
  classDef muted fill:#f5f5f4,stroke:#a8a29e,color:#171717,stroke-width:1px
  classDef accent fill:#3d1a9b,stroke:#3d1a9b,color:#ffffff,stroke-width:1px
  class I1 entry
  class I0,O0,O1 muted
  linkStyle default stroke:#737373,stroke-width:1px
```

### Exit

If the operator is gone, or anyone published the coin (it takes no key of the payment, only on-chain
fees), the merchant and the buyer together spend it through `exit` after `older(operatorExitDelay)`. The
script pins no output, and the arbiter is not among the signers.

```mermaid
flowchart LR
  subgraph IN["Inputs"]
    direction TB
    I0(["in 0 · the published coin<br/>PaymentOpen.exit or PaymentDisputed.exit"])
  end
  TX(("Exit"))
  subgraph OUT["Outputs"]
    direction TB
    O0["out 0… · what merchant and buyer sign<br/>unconstrained"]
  end
  I0 --> TX
  TX --> O0

  classDef default fill:#ffffff,stroke:#d4d4d4,color:#171717,stroke-width:1px
  classDef entry fill:#f45d3c,stroke:#f45d3c,color:#ffffff,stroke-width:1px
  classDef muted fill:#f5f5f4,stroke:#a8a29e,color:#171717,stroke-width:1px
  classDef accent fill:#3d1a9b,stroke:#3d1a9b,color:#ffffff,stroke-width:1px
  class I0 entry
  class O0 muted
  linkStyle default stroke:#737373,stroke-width:1px
```

### Rejected: a claim with an extra output

A submitter adds a zero-value `OP_RETURN` output to a claim. Every payout still meets its minimum,
but `claim` requires `tx.numOutputs == 4` and the operator refuses the spend (on mutinynet:
`OP_NUMEQUALVERIFY failed`). The picture does not balance on purpose.

```mermaid
flowchart LR
  subgraph IN["Inputs"]
    direction TB
    I0(["in 0 · the payment<br/>PaymentOpen.claim"])
  end
  TX(("rejected<br/>tx.numOutputs == 4"))
  subgraph OUT["Outputs"]
    direction TB
    O0(["out 0 · merchantScript<br/>≥ V − fee"])
    O1(["out 1 · feeScript<br/>≥ fee"])
    O2["out 2 · the submitter's OP_RETURN<br/>0"]
    O3["out 3 · extension<br/>OP_RETURN · 0"]
    O4["out 4 · anchor<br/>P2A · 0"]
  end
  I0 --> TX
  TX --> O0
  TX --> O1
  TX --> O2
  TX --> O3
  TX --> O4

  classDef default fill:#ffffff,stroke:#d4d4d4,color:#171717,stroke-width:1px
  classDef entry fill:#f45d3c,stroke:#f45d3c,color:#ffffff,stroke-width:1px
  classDef muted fill:#f5f5f4,stroke:#a8a29e,color:#171717,stroke-width:1px
  classDef accent fill:#3d1a9b,stroke:#3d1a9b,color:#ffffff,stroke-width:1px
  class I0 entry
  class O2,O3,O4 muted
  class O0,O1 accent
  linkStyle default stroke:#737373,stroke-width:1px
```
