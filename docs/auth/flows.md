# Authentication flows

Endpoints and verification steps of the auth flows. The client signing code is in
`src/lib/auth/{signed-envelope,signed-request,signature,vault}.ts`.

## Signed request envelope (v3)

Every mutation is signed by the client (`postSigned`) and verified by `signedRoute`
(`src/lib/auth/signed-route.ts`). The signed message is the JSON string, fields in this fixed order:

```
{ domain: "antigone-pay", v: 3, audience, method, path, ts, nonce, bodySha256 }
```

- `domain` is the domain separation tag: the same mnemonic may be used in Antigone, and the tag stops a
  signature made for one app from verifying in the other.
- `audience` is the origin (`scheme://host[:port]`) of the gateway the request is for
  ([Audience](#audience)).
- `path` is pathname + query string exactly as sent; `bodySha256` is the hex SHA-256 of the raw body.
- Headers: `x-request-signature` (Schnorr, hex), `x-request-timestamp` (ms), `x-request-nonce`,
  `x-request-audience`.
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
   it is a registered `Account` (else 403 "Register this account first"); the check runs after the rate
   limit and before the signature, so nothing is stored for a refused request, and the handler's upsert
   creates the row. Used by `POST /api/merchant/payments`, `/[id]/cancel`, `/[id]/refund-offer`,
   the signed reads `POST /api/merchant/payments/read` and `/[id]/read`, and
   `PUT /api/merchant/settings`, so the mobile app sets up the merchant, creates and cancels
   payments, reads them and offers partial refunds with the account key and no session cookie).
   **The arbiter is never a merchant.** `session` and `merchant` routes refuse `ADMIN_PUBKEY` with 403
   "The arbiter account cannot be a merchant", by session and by header, and so do `/api/v1` API keys
   (`requireApiKey`), `saveMerchantSettings` and `registerBuyer`. `isArbiterKey`
   (`src/lib/backend/admin-key.ts`) compares **x-only** keys: signatures are x-only, so the holder of
   `02…` also signs for `03…`.
2. Missing headers, a nonce that does not match `NONCE_PATTERN` (`^[A-Za-z0-9_-]{8,64}$`; the client
   sends `crypto.randomUUID()`) or a non-integer timestamp → 401.
   Then the audience: no `x-request-audience` header → 401; another origin than this gateway's → 401 ("This
   request was signed for another address. Use …"); `APP_URL` unset in production or invalid → 503.
   Then the per-IP rate limit (step 5), before the body is read, when the client IP is known.
3. Body size cap: JSON bodies default to 32 KiB (`DEFAULT_JSON_MAX_BYTES`, overridable per route with
   `maxBytes`), checked on `Content-Length` and, while reading, on the bytes received: a chunked body without a
   length is cut off at the cap, never buffered whole → 413. The whole body must arrive within
   `BODY_READ_TIMEOUT_MS` (10 s) → 408.
4. Invalid JSON → 400, and so are a UTF-8 BOM and invalid UTF-8: a lenient decoder would change the text, and
   the stored evidence would no longer hash to the signed bytes; for `body-pubkey`, a `pubkey` that is not a compressed lowercase-hex key
   (`pubkeySchema`, `^0[23][0-9a-f]{64}$`) → 400.
5. Pre-storage rate limit (`rateLimit: { name, limit, windowMs }`) per client IP (`clientIp`: first
   `x-forwarded-for` hop, else `x-real-ip`; checked at the end of step 2; without either header, in local
   development, it is checked here, once the signer is named, and the bucket falls back to the signer
   pubkey, or the payment id for `payment-buyer`) → 429. Every `body-pubkey`, `payment-buyer` and `chat-party`
   route gets `DEFAULT_PUBLIC_RATE_LIMIT` (20/min, bucket
   `public`) unless it names its own: anyone can mint a key and sign, so a valid signature alone would
   not stop a flood of `SignedAction` rows. Session/admin routes have no default. The in-memory
   buckets do not survive restarts or scale across instances (best effort). The client IP is the
   **first** `x-forwarded-for` hop: correct on Vercel, which overwrites the header with the real
   client IP, but spoofable behind a proxy that appends to a client-supplied header (a client could
   then pick its own bucket); deploy elsewhere only behind a proxy that overwrites it.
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
7. The server rebuilds the envelope from the request itself, with its **own** audience, and verifies the Schnorr signature
   (also covers a tampered body, path or method) → 401 when invalid.
8. The body is validated with the Zod schema → 422. Its nonce is not consumed: sent again, the same
   request is refused again.
9. A `SignedAction` row is inserted. Its unique `nonce` is the anti-replay store, written only after a
   valid signature, kept forever → replay 409. Nothing is written before steps 1–8 pass. Then the
   handler runs.

**Signed reads (`evidence: false`).** A route that only reads (`POST /api/merchant/payments/read` and
`/[id]/read`) needs the signature to know who asks, not as evidence. With `evidence: false` step 9
stores only the nonce, in `signed_nonce` (`SignedNonce`), until `ts + NONCE_RETENTION_MS` (the 120 s
of freshness plus 5 minutes for clocks that differ): a replay is still 409, and once the nonce is
forgotten the request is refused as stale. Each such request deletes up to `NONCE_PRUNE_BATCH` (50)
expired nonces, so the table holds only a few minutes of reads. The handler gets `action: null` (a
compile error if it uses it). Never set it on a route that writes: the row is the evidence.

### Audience

`currentAudience()` (`src/lib/auth/audience.ts`) is the origin a request is signed for:

- **In a browser, the page's own origin**, never a value the server reports. A preview deployment or a
  look-alike site only obtains signatures for its own origin, which this gateway refuses.
- **On the server, the origin of `APP_URL`**, never the `Host` header. The `x-request-audience` header
  is only the client's claim, for a readable error.
- **The mobile app** signs for the origin of the gateway it calls.

So every deployment needs its own `APP_URL`, and people must use the app at exactly that origin: on
another alias (a `*.vercel.app` name, `www`) signing answers 401 and stored evidence does not verify.
A preview deployment that inherits production's `APP_URL` refuses every signature (fail closed).

The audience is stored with the evidence (`signed_action.audience`, `SignedActionRecord.audience`) and
`verifySignedAction` requires it to be an expected one (`expected.audience`, default
`evidenceAudiences()`) before it checks the signature, so a server cannot pass off settings signed on
another deployment. `evidenceAudiences()` is this gateway's origin plus the origins it had before
(below). Incoming requests and logins accept `currentAudience()` only.

### Changing the gateway's domain

Every stored record names the origin it was signed for. If `APP_URL` simply changed, no record would
verify, and with them every live payment: buyers could no longer confirm or report a problem while the
keyless `claim` keeps running. So the old origin goes into **`NEXT_PUBLIC_PREVIOUS_ORIGINS`**
(comma-separated origins, `src/lib/auth/previous-origins.ts`), which browsers and server accept **only
for stored evidence**. It is inlined at build time, never read from a server response, and an entry that
is not an `http(s)` origin fails the build.

1. Set `APP_URL` (and `NEXTAUTH_URL`) to the new origin and add the old one to
   `NEXT_PUBLIC_PREVIOUS_ORIGINS`. **Rebuild** and deploy: changing the variable at runtime does not reach
   browsers.
2. Tell people before the switch. Browser storage belongs to an origin, so the new address starts empty:
   merchants and the admin restore their account with the seed phrase, buyers open their payment with the
   **receipt code**, and each browser pins the arbiter key again on first sight. A buyer who relied on the
   old address's storage needs the code from it: keep the old address serving until its payments settle, or
   make the change with few payments open.
3. Links already sent point at the old address: redirect `/pay/*` to the new one (once buyers no longer
   need the old address's storage) and reissue the unopened ones.
4. The mobile app verifies against the origin of the gateway it is configured for, without a list of
   previous ones: it needs a build with the new address, and refuses evidence signed for the old one until
   merchants and the arbiter have saved their settings again.
5. Ask the arbiter and the merchants to save their settings again, and drop the old origin from the list
   when no live payment points at a record signed for it. **Keep the old domain registered** while it is
   listed: whoever controls it could collect signatures that this gateway accepts as evidence.

### Release notes: v2 → v3

Records signed before v3 have no audience and **never verify again**; there is no fallback, which would
accept what v3 is meant to refuse, and `NEXT_PUBLIC_PREVIOUS_ORIGINS` does not help them. **At this deploy
funded payments lose their verification in the browser**: buyers cannot confirm or report a problem,
merchants cannot refund from the dashboard, while the keyless `claim` and `fallback` keep running. So:

1. Deploy only on a database with **no payment in `awaiting_payment`, `paid` or `disputed`** (nor an
   `expired` one with a coin), or on a wiped one.
2. The **arbiter saves the fee settings again first**: payment creation answers 503 until then.
3. Merchants save their payout settings again (no buyer can register before), and their webhook settings.
4. Links still `created` must be **reissued**: they froze the old fee action, so registration answers 409.
5. The mobile app must be updated together with the gateway: an old build gets 401 on every signed call.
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

The client obtains a nonce, signs `loginChallengeMessage(audience, nonce, pubkey)` =
`"antigone-pay:login ${audience} ${nonce} ${pubkey}"` (plain
Schnorr, not the envelope; domain-tagged so a login signature made for Antigone cannot log in here,
and bound to the [audience](#audience): the browser signs its own origin, the server checks its `APP_URL`
origin, so another site cannot relay this gateway's challenge to a user and log in with the answer;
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
