# Cryptography (cross-cutting)

Every key, signature and hash the gateway relies on, and who checks what. The rule: the server
never holds a key that moves funds, and no client takes the server's word for anything about funds.

## Trust limits

What the design does not protect against:

- **Served code.** On the web, the gateway serves the JavaScript that handles merchant keys and
  receipt codes: whoever controls the deployment or a build dependency could ship code that steals
  them. Browser-side verification defends against wrong data from the server, not against wrong code.
  The installed mobile app is not exposed in the same way.
- **The operator.** The keyless leaves (`claim`, `bounce`, `renew`, `fallback`) are enforced only by
  the Arkade operator, which co-signs after running the script. A malicious operator or a thief of
  its key could spend those coins, so it is a trusted party for covenant enforcement, not only for
  liveness.
- **A forced unilateral exit.** Anyone who pays the on-chain fees can unroll a payment's coin; then only
  merchant and buyer together can spend it and the arbiter has no say
  ([contract.md](contract.md#what-the-contract-cannot-enforce)).

## Keys

| Key                              | Who holds it                                                                                                                                                                                      | Used for                                                                                                                                                                                                  |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Merchant key                     | the merchant's browser (derived from a BIP39 mnemonic, encrypted with the passphrase; unlocked in memory only, for at most 15 idle minutes, [auth/keys-vault.md](auth/keys-vault.md))             | login, signed settings/webhook/API keys, `merchantPk` of every contract, `refund` and the merchant half of `release`                                                                                      |
| Arbiter (admin) key              | the gateway owner's browser; `ADMIN_PUBKEY` names it                                                                                                                                              | signed fee settings, `arbiterPk` (`arbitrate`, Phase 4)                                                                                                                                                   |
| Buyer key                        | derived from a fresh 128-bit receipt code per checkout attempt (HKDF with the payment id), kept in the buyer's browser (`pay:<id>`, the code stays there) and in the buyer's own copy of the code | registration, `buyerPk` (`release` half, `dispute`)                                                                                                                                                       |
| Operator signer key              | the Arkade operator                                                                                                                                                                               | co-signs every spend after running the Arkade Script; its x-only key is in every Arkade address                                                                                                           |
| `AT_REST_KEY`                    | the server                                                                                                                                                                                        | AES-256-GCM of webhook secrets and business columns at rest, each bound to its row ([data.md](data.md#encryption-at-rest)); the seal of each payment's terms; rotatable through a keyring; moves no funds |
| Webhook secret (`whsec_`)        | the server (encrypted) and the merchant                                                                                                                                                           | HMAC-SHA256 of webhook bodies                                                                                                                                                                             |
| API key (`sk_`)                  | the merchant's server; the gateway keeps its sha256                                                                                                                                               | `Authorization: Bearer` on `/api/v1`                                                                                                                                                                      |
| `NEXTAUTH_SECRET`, `CRON_SECRET` | the server                                                                                                                                                                                        | session JWTs; the schedules' bearer                                                                                                                                                                       |

All public keys travel as 33-byte compressed secp256k1 hex (`0[23]…`); signatures and contract keys
use the x-only form (BIP340).

## Signatures

- **Signed requests** (envelope v3, `src/lib/auth/signed-envelope.ts`): Schnorr over
  `antigone-pay` domain, audience (the gateway's origin, [auth/flows.md](auth/flows.md#audience)), method, path + query, timestamp, nonce and the body's sha256, checked by
  `signedRoute` and stored as a `SignedAction` ([auth/flows.md](auth/flows.md)). Signers:
  `session`, `admin`, `body-pubkey`, `payment-buyer`.
- **Login**: Schnorr over `antigone-pay:login <audience> <nonce> <pubkey>` (no envelope; the gateway's origin, so a relayed challenge is useless), single-use challenge.
- **Signed evidence re-verified in browsers** (`verifySignedAction`): the merchant's payout settings
  (checkout and merchant dashboard), the arbiter's fee settings (against the browser's arbiter pin,
  TOFU, `src/lib/arbiter-pin.ts`), the merchant's webhook action (dashboard). The record must be signed for this gateway's origin, or one it had before (`NEXT_PUBLIC_PREVIOUS_ORIGINS`, [auth/flows.md](auth/flows.md#changing-the-gateways-domain)). Values are read from
  the signed body, never from the columns next to it.
- **Arkade spends** (BIP340 tapscript signatures): `release` needs buyer + operator (its outputs are fixed
  by the script, the same as `claim`, so a merchant signature protected nothing:
  [contract/release-buyer-only-security.md](contract/release-buyer-only-security.md); contract version
  `v1` also needed the merchant), `partialRefund` needs merchant + buyer +
  operator (a partial refund is the merchant's choice of split, so the buyer must sign too), `refund` merchant + operator, `dispute` buyer + operator, `arbitrate` arbiter + operator; `claim`,
  `bounce`, `fallback` and `renew` need only the operator, which runs the Arkade Script first
  (Bitcoin checks the signatures alone: [contract.md](contract.md#what-the-contract-cannot-enforce)); the unilateral
  `exit` needs merchant + buyer, without the operator. The arbiter's `arbitrate` follows the same rule: the admin's browser re-derives the contract from
  the stored parameters (the address must match) and reads the coin from the indexer at the derived
  disputed script before it signs. A signer signs only a transaction its own browser built from
  **verified** parameters and a coin read from the operator's indexer; `partialRefund` (and a legacy
  `release`) is one round per party (R-P2-32): the first signer's signatures are copied into the
  second's own build only after the txids match. Every derivation uses the payment's own contract
  version, found in the app's bundled registry ([contract.md](contract.md#contract-versions)): the server
  sends a version label, never artifacts.
- **Webhooks**: `x-gateway-signature: t=<unix>,v1=<HMAC-SHA256(secret, "t.body")>`;
  `verifyPaymentEvent` also checks the contract against the merchant's own key, payout scripts and
  pins (arbiter key, highest fee, gateway timing), recomputes `paymentRef` and re-derives the address
  ([merchant/webhooks.md](merchant/webhooks.md)). None of that proves a payment: `verifyPaymentCoin` reads the coin
  from the operator's indexer. The gateway sends events only to the URL of the merchant's signed webhook action,
  re-verified on the server, and reveals the secret only to a request signed by the merchant key.

## Hashes and derivations

| Value                  | Definition                                                                                                                         | Where                                    |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| `paymentRef`           | `sha256(merchantPk ‖ paymentId ‖ u16be len ‖ reference ‖ nonce)`; binds the contract to one payment                                | `src/lib/contract/payment-ref.ts`        |
| Contract address       | Taproot of the compiled `PaymentOpen` leaves with the 13 constructor arguments, on the operator's key                              | `deriveContract` (`derive.ts`)           |
| `contractVersion`      | `sha256(sha256(artifact) ‖ sha256(disputedArtifact))`                                                                              | `contractVersionOf` (`versions.ts`)      |
| API key hash           | `sha256` of a tag, the merchant's key and the secret, compared in constant time; stored encrypted                                  | `src/lib/api-keys.ts`                    |
| Chat `ctx`, commitment | [crypto/chat.md](crypto/chat.md#envelope)                                                                                          | `src/lib/crypto/message-envelope.ts`     |
| Link pin               | first 128 bits of the sha256 of the order the pay page shows, in the link's fragment ([checkout.md](checkout.md#the-payment-link)) | `src/lib/link-pin.ts`                    |
| Link token             | first 128 bits of an HMAC-SHA256 of the payment id, under a key derived from `AT_REST_KEY`: reads the order                        | `paymentAccessToken` (`payment-seal.ts`) |
| Payment seal           | HMAC-SHA256, under a key derived from `AT_REST_KEY`, of a payment's frozen terms ([data.md](data.md#sealed-payments))              | `src/lib/crypto/payment-seal.ts`         |
| Quote seal             | the same, of the id and the `amount`, `fee` and `rate` a priced payment got at registration ([data.md](data.md#sealed-payments))   | `payment-seal.ts`                        |
| Buyer seal             | the same, of the id and the key that registered: only that key reads the order without the link                                    | `payment-seal.ts`                        |
| Price quote            | DIA's EIP-712 `OracleIntent`, secp256k1 signature by a key pinned in the app ([checkout/rates.md](checkout/rates.md))              | `src/lib/rate/quote.ts`                  |
| Body hash              | `sha256(raw body bytes)` hex, inside every signed envelope                                                                         | `bodySha256Hex`                          |

## What each party verifies

| Party    | Verifies                                                                                                                                                                                                                    | Code                                        |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| Buyer    | the whole contract before paying (payout signed by the merchant, fee by the pinned arbiter, own key, refund address (the key's own wallet address, or the one the buyer entered), timing, `paymentRef`, re-derived address) | `verifyPaymentContract`                     |
| Buyer    | that the order shown is the one the link was made for                                                                                                                                                                       | `checkLinkPin`                              |
| Buyer    | the same contract on the pay page before signing the release; the coin from the indexer                                                                                                                                     | `useContractVerification`, `useReceiptCoin` |
| Merchant | each payment's contract against the key in its browser and any payout address it signed; every coin from the indexer before refund, co-sign or renew                                                                        | `verifyMerchantPayment`, `pickPaymentCoin`  |
| Merchant | that a new payment's link is for its key and the order it typed, before showing it                                                                                                                                          | `isRequestedLink`                           |
| Merchant | each webhook (HMAC, then the contract against its own key, payout scripts, arbiter pin, max fee and timing), then the coin on the indexer                                                                                   | `verifyPaymentEvent`, `verifyPaymentCoin`   |
| Operator | the Arkade Script of every spend and the signatures of its leaf                                                                                                                                                             | the operator                                |

The dispute chat is in [crypto/chat.md](crypto/chat.md): envelope v2 (a random content key
per message, from which the ephemeral key, a signed commitment and the three wrapped keys all derive:
ECDH + HKDF-SHA256 + AES-256-GCM, bound to the payment, position, sender and recipients), signer `chat-party`, hash chain. Each reader checks
the signature, the chain, that the message is sealed for exactly the three keys it trusts, and that all
three wrapped keys are right, so a message is readable by everyone or by nobody.

Known limits (rollback of older signed actions, merchant identity and amount of a link without a pin, TOFU
arbiter pin): [contract.md](contract.md#how-the-buyers-browser-verifies-a-contract),
[merchant.md](merchant.md).
