# Authentication flows

Endpoints and verification steps of the auth flows. The client signing code is in
`src/lib/auth/{signed-envelope,signed-request,signature,vault}.ts`.

## Signed request envelope (v2)

Every mutation is signed by the client (`postSigned`) and verified by `signedRoute`
(`src/lib/auth/signed-route.ts`). The signed message is the JSON string, fields in this fixed order:

```
{ domain: "antigone-pay", v: 2, method, path, ts, nonce, bodySha256 }
```

- `domain` is the domain separation tag: the same mnemonic may be used in Antigone, and the tag stops a
  signature made for one app from verifying in the other.
- `path` is pathname + query string exactly as sent; `bodySha256` is the hex SHA-256 of the raw body.
- Headers: `x-request-signature` (Schnorr, hex), `x-request-timestamp` (ms), `x-request-nonce`.
  (`x-gateway-signature` is reserved for outbound webhooks.)

`signedRoute({ schema, signer, handler })` pipeline and status codes:

1. Auth gating by signer: `session` (no session → 401), `admin` (no session → 401, not admin → 403),
   `body-pubkey` (the `pubkey` field of the JSON body, for pre-session routes such as register),
   `payment-buyer` (JSON only: the `buyerPubkey` of the payment named by the route's `id`, read
   after the rate limit; unknown payment → 404, no buyer registered yet → 409; any other key fails
   the signature check → 401; used by the pay page's `POST /api/pay/[id]/release` and `/dispute`),
   `chat-party` (JSON only: the `pubkey` field of the body, which must be the merchant, the buyer or
   `ADMIN_PUBKEY` of the payment named by the route's `id`; unknown payment → 404, any other key →
   403, then the signature check → 401; used by `POST /api/chat/[id]/messages` and `/read`,
   [crypto/chat.md](../crypto/chat.md)), `merchant` (a merchant with or without a session: without
   an `x-request-pubkey` header it is `session`; with one, the header's key signs, after a per-IP
   rate limit (`MERCHANT_KEY_RATE_LIMIT`, 60/min), and must be a registered merchant → else 403 "Not
   a merchant: save your business name and payout address first". A route with `createsMerchant`
   (only `PUT /api/merchant/settings`) instead lets a header key with no `Merchant` row through when
   it is a registered `Account` (else 403 "Register this account first") and not `ADMIN_PUBKEY`
   (else 403 "The arbiter account cannot be a merchant"); both checks run after the rate limit and
   before the signature, so nothing is stored for a refused request, and the handler's upsert
   creates the row. Used by `POST /api/merchant/payments`, `/[id]/cancel`, `/[id]/refund-offer`,
   the signed reads `POST /api/merchant/payments/read` and `/[id]/read`, and
   `PUT /api/merchant/settings`, so the mobile app sets up the merchant, creates and cancels
   payments, reads them and offers partial refunds with the account key and no session cookie).
2. Missing headers, a nonce that does not match `NONCE_PATTERN` (`^[A-Za-z0-9_-]{8,64}$`; the client
   sends `crypto.randomUUID()`) or a non-integer timestamp → 401.
3. Body size cap: JSON bodies default to 32 KiB (`DEFAULT_JSON_MAX_BYTES`, overridable per route with
   `maxBytes`), checked on `Content-Length` and on the bytes actually read → 413.
4. Invalid JSON → 400; for `body-pubkey`, a `pubkey` that is not a compressed lowercase-hex key
   (`pubkeySchema`, `^0[23][0-9a-f]{64}$`) → 400.
5. Pre-storage rate limit (`rateLimit: { name, limit, windowMs }`) per client IP (`clientIp`; without
   a proxy header the bucket falls back to the signer pubkey, or the payment id for `payment-buyer`)
   → 429. Every `body-pubkey`, `payment-buyer` and `chat-party` route gets
   `DEFAULT_PUBLIC_RATE_LIMIT` (20/min, bucket `public`) unless it names its own: anyone can mint a
   key and sign, so a valid signature alone would not stop a flood of `SignedAction` rows.
   Session/admin routes have no default. The budget holds across instances (a `rate_limit` row in
   Postgres) and fails open to the instance's own count when the database cannot answer. Which header
   names the client, and why it fails open: [../ddos.md](../ddos.md#2-request-budgets-srclibauthrate-limitts).
6. Freshness: older than `SIGNED_REQUEST_TTL_MS` (120 s) or more than `SIGNED_REQUEST_CLOCK_SKEW_MS`
   (5 s) in the future → 401.
7. The server rebuilds the envelope from the request itself and verifies the Schnorr signature
   (also covers a tampered body, path or method) → 401 when invalid.
8. A `SignedAction` row is inserted. Its unique `nonce` is the anti-replay store, written only after a
   valid signature → replay 409. Nothing is written before steps 1–7 pass. Rows that are evidence are
   kept for ever; unreferenced ones on a few paths are pruned after 90 days, long after step 6 stops
   accepting the request ([../data.md](../data.md#retention)).
9. The body is validated with the Zod schema → 422; then the handler runs.

`raw` mode (`body: "raw"`, mandatory `maxBytes`, 413) exists for non-JSON uploads.

Every pubkey accepted from a client (challenge, login, register, `body-pubkey`) goes through
`pubkeySchema` in `src/validators/index.ts`: 33-byte compressed secp256k1, lowercase hex. Evidence rows are returned
to clients through `toSignedActionRecord` and re-verified with `verifySignedAction`.

## Registration — `POST /api/auth/register`

`signedRoute` with signer `body-pubkey`; the client signs with the freshly derived key (no session yet).

1. Pre-storage rate limit, bucket `register`, 5/min per IP (falls back to the pubkey) → 429, before
   anything is stored.
2. Envelope verified against the body `pubkey` (see above); a replayed old registration → 409, so it
   cannot revert a username.
3. Body `{ pubkey, username }` validated with `registerSchema` (`pubkeySchema`; `usernameSchema`:
   [the username rule](../auth.md#usernames), the same the create and restore forms use) → 422.
4. `upsert` of the `Account` by `pubkey`; DB error → 500.

Used by account creation (generated mnemonic) and by restore only for a key the server does not know yet
(restore signs in first; a re-registration would overwrite the stored username). Creation then signs in
with the same challenge → `signIn` steps as login, so the user lands on `/dashboard` without retyping
the passphrase.

## Challenge — `POST /api/auth/challenge`

1. Body `{ pubkey }` validated with `challengeSchema` (`pubkeySchema`); invalid → 400.
2. Rate limit, 10/min **per client IP** (falls back to the pubkey without a proxy IP header), shared
   across instances as in step 5 of the pipeline above → 429.
3. Generates a 32-byte hex `nonce`, expiry 30 seconds.
4. Deletes up to 100 expired challenges (the [prune job](../lifecycle.md#the-prune-job) takes the
   rest), then **creates** a new `Challenge` keyed by its nonce.
5. Returns the saved `Challenge` (`{ pubkey, nonce, expiry }`).

Challenges are keyed by nonce and a pubkey may have several pending ones; the limit is per IP, not
per pubkey. Merchant pubkeys are public (every checkout shows one), so with an upsert by pubkey or a
per-pubkey bucket anyone could replace a merchant's pending challenge or exhaust its quota and keep
the merchant from logging in.

## Login — NextAuth `[...nextauth]`

The client obtains a nonce, signs `loginChallengeMessage(nonce, pubkey)` = `"antigone-pay:login ${nonce} ${pubkey}"` (plain
Schnorr, not the envelope; domain-tagged so a login signature made for Antigone cannot log in here,
helper in `signed-envelope.ts`, check in `login-signature.ts`) and calls
`signIn("credentials", …)`. `authorize()` in `src/lib/auth-options.ts`:

1. `loginSchema` validates `{ pubkey, nonce, signature }` (`pubkey` with `pubkeySchema`).
2. Loads the `Challenge` by nonce; checks existence, matching pubkey, not expired.
3. Verifies the Schnorr signature.
4. Deletes the challenge (single use; second attempt → "Challenge already consumed").
5. Requires an existing `Account` ("Account not found" otherwise).

## Session

- `CredentialsProvider`, `jwt` strategy, 24 h. `NEXTAUTH_SECRET` is read by NextAuth at runtime.
  It must be at least 32 characters: `src/instrumentation.ts` runs `nextAuthSecret()` (`src/lib/config.ts`)
  when a server starts, and a production server with a weaker value fails every request.
- `jwt` callback copies `pubkey`/`username` and sets `isAdmin = (getAdminPubkey() === pubkey)` on every
  call (always false when `ADMIN_PUBKEY` is missing or invalid).
- `session` callback exposes `session.user = { pubkey, username, isAdmin }`.
- `src/proxy.ts` reads the JWT with `getToken` to gate pages (see [../auth.md](../auth.md)).
