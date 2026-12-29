# Browser tests (cross-cutting)

`pnpm test:e2e` opens the app in a real browser with [Playwright](https://playwright.dev/docs/intro). It needs
no `.env`, no running database and no Arkade operator; only the tests that [pay](#paying) need mutinynet and test sats, and are
skipped without them. (`pnpm e2e:happy` and `pnpm e2e:dispute` are
something else: scripts that move test sats on mutinynet, [lifecycle.md](lifecycle.md#end-to-end-check).)

```bash
pnpm test:e2e:install                  # once, and after a Playwright update: downloads Chromium
pnpm test:e2e                          # everything
pnpm test:e2e home                     # the files whose path matches "home"
pnpm test:e2e -g "opens an account"    # the tests whose title matches
pnpm test:e2e home --headed            # watch it
pnpm test:e2e home --debug             # step through it with the inspector
pnpm exec playwright show-report       # the last run's HTML report
pnpm test:e2e:windows                  # the other profiles, same arguments
pnpm test:e2e:lightning
```

A failed test leaves a screenshot and a trace (DOM snapshots, console, network, step by step) in
`test-results/` and in the report; `pnpm exec playwright show-trace <trace.zip>` opens one alone. **Do not share the
report or the traces of a paid run**: they hold what was typed, seed phrases and receipt codes included. The app's own
output is in `antigone-pay-playwright-next-<app port>.log` (`-next-windows-…`, `-next-lightning-…` for the other
[profiles](#profiles)) in the system's temporary directory.

## How the app starts and stops

`playwright.config.ts` runs `e2e/global-setup.ts` once per run, always with a new stack:

1. it stops if one of its ports is taken;
2. an embedded Postgres starts in a temporary directory and gets every migration, and the stand-ins for the
   operator and the price oracle start;
3. `next dev` starts with its own build directory, `.next-playwright/`, so a developer's `next dev` can keep
   running (`E2E_DIST_DIR` names another one: it must start with `.next-playwright`, without a path);
4. once it answers from the database, the fee settings are saved with the admin key of the run
   (`e2e/fee-settings.ts`: 1%), because a gateway without them takes no payments;
5. it asks once for `/login`, `/create`, a pay page and the two routes a priced one calls (the rates, and
   the registration, where a `GET` answers 405), so that `next dev` has compiled them before
   a test's time starts (a page that is slow or fails is left to its test), and the tests begin.

With `--ui` the setup runs **once, when the window opens**: edited tests are picked up, an edited setup
(`global-setup.ts`, `operator.ts`, `oracle.ts`, `ports.ts`) is not. Close the window and start it again. A window older than the
stand-in operator below fails every test with that advice (`setupRunning` in `e2e/test.ts`).

The Arkade operator the app talks to is a stand-in (`e2e/operator.ts`). It reads mutinynet's `GET /v1/info` once, as it
starts (or uses a stored copy), and answers it itself: enough for addresses and fees. The rest it passes on to mutinynet, but
the fixture of `e2e/test.ts` lets a browser ask for more than the info only in a test with `mutinynet: true`; in the
others wallets have no operator and nothing can be paid.
The public block explorer the wallet also reads is answered in the browser by the fixture of `e2e/test.ts` (empty).

| What     | Port | Variable that moves it |
| -------- | ---- | ---------------------- |
| App      | 3300 | `E2E_APP_PORT`         |
| Postgres | 5440 | `E2E_DB_PORT`          |
| Operator | 3301 | `E2E_OPERATOR_PORT`    |
| Oracle   | 3302 | `E2E_ORACLE_PORT`      |

The price oracle is a stand-in too (`e2e/oracle.ts`): the app's `DIA_RPC_URL` points at it, and it answers as
DIA's registry does, with quotes signed by the constant test key of `src/test/dia-oracle.ts`, which the app trusts
through `NEXT_PUBLIC_TEST_RATE_SIGNER` (a production build ignores it). Constant, because `next dev` inlines the public
half in its bundle and `.next-playwright/` is kept between runs. A
bitcoin costs €2,491,818.18 there (`ORACLE_PRICES`), so €50.00 is 2,007 sats. `POST /down` makes it fail and
`POST /up` answers again, for the whole app: only `e2e/currency.spec.ts` may depend on the rate or stop the
oracle (`create-payment.spec.ts` only shows an estimate), and it also empties
`oracle_quote`, as a stored quote is used for 60 s whatever the oracle does. `src/test/e2e-oracle.db.test.ts`
(`pnpm test:db`) checks the stand-in against the server's own code.

**Environment.** The app gets only what `appEnv` (`scripts/lib/app-stack.ts`) and the setup put together: a few
system variables of the shell, secrets drawn for the run, `NEXT_PUBLIC_FIAT_PRICING_ENABLED=true` with the oracle's two variables (every profile), and an empty value for every other variable
`.env.example` names. The empty values matter: Next and the Prisma CLI also read the checkout's `.env` files,
which may point at a real database, but never over a variable that is set. **A new variable must be in
`.env.example`**, or a developer's value reaches the tests. The operator URL points at the stand-in.

**Stopping.** The setup returns the function that stops both and deletes the database directory; it runs after a
failed run too. On Ctrl+C the same is done as the process exits. On Windows it can take half a minute (`taskkill`
walks the process tree). Only killing the Playwright process itself from outside leaves the two running: the next
run then says which port is taken. The "SYNCHRONOUS TERMINATION NOTICE" at the end of a run comes from the
`embedded-postgres` package and is harmless: the database has already stopped. This is a global setup and not
Playwright's `webServer` because on Windows `webServer` kills its command outright, leaving behind the database
directory and the lines `next dev` adds to `tsconfig.json`.

The first run compiles the app and takes about a minute, later ones about half of it. Fonts come from Google at
the first compile (`next/font`), so that one needs the internet.

<a id="groups"></a>

**Memory.** A run's `next dev` can take about 15 GB, and on a machine that runs out it dies, taking the run's
verdict with it. Run the suite in groups there, one after the other: each run starts a new app, which frees the
memory of the one before. `--workers=1` also keeps the browsers to one.

```bash
pnpm test:e2e home products docs mobile --workers=1
pnpm test:e2e create-account accounts restore onboarding --workers=1
pnpm test:e2e settings api-keys webhooks admin --workers=1
pnpm test:e2e create-payment manage-payments currency unsafe-links --workers=1
pnpm test:e2e wallet other-device pay-payment refund --workers=1
pnpm test:e2e dispute paid-receipt wrong-payments --workers=1
```

<a id="profiles"></a>

## Profiles

Some features need an app started differently. `E2E_PROFILE` chooses it, and with it which tests run; the two
scripts set it (`scripts/e2e-profile.ts`). Each profile has its own build directory, log, `test-results/` and
`playwright-report/`, with the profile at the end of the name (`pnpm exec playwright show-report
playwright-report-windows`).

| Profile     | Tests            | The app also gets                                                                 |
| ----------- | ---------------- | --------------------------------------------------------------------------------- |
| `default`   | `e2e/`           |                                                                                   |
| `windows`   | `e2e/windows/`   | test timing: dispute window 180 s, arbitration 120 s, renewal open from the start |
| `lightning` | `e2e/lightning/` | `NEXT_PUBLIC_LIGHTNING_ENABLED=true`                                              |

The default run skips the two directories. Two profiles can run at once if you move the ports of one, which are the
same for all; look at `git status` afterwards, as both runs put `next-env.d.ts` back. The same profile cannot run twice at
once in a checkout.
`playwright.config.ts` stops a run after 15 minutes in CI and after 60 elsewhere.

## Writing a test

Files are `e2e/<what>.spec.ts`. Import `test` and `expect` from `./test`, not from Playwright: that `test` also
fails when the page throws, logs a console error or breaks the Content-Security-Policy
([security-headers.md](security-headers.md)). Find elements by role and accessible name. Tests share one
database and can run in parallel, so each creates the data it needs and counts on no empty table.

The fixture also hides the badge of `next dev`, which would cover the account menu, and gives each test its own
client address (`x-real-ip`), so that tests do not use up each other's [rate limits](ddos.md).

| Fixture        | What it gives                                                                                                                                                       |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `openBrowser`  | another browser that shares nothing with `page`, checked like it and closed at the end                                                                              |
| `customerPage` | one of them, signed in to nothing                                                                                                                                   |
| `allowErrors`  | `allowErrors(/text/, /url/)`: console errors matching it, from then on, do not fail this test; the second pattern, optional, is for the address of a failed request |
| `wallet`       | [test sats](#test-sats) to pay with                                                                                                                                 |

Uncaught exceptions and CSP violations fail a test whatever it allows.

It runs a development build: the policy also allows `'unsafe-eval'` and local connections, and the report-only
policy is not sent.

**Signed-in tests.** The session comes from a signature by a key that lives encrypted in the browser, so there is
no shared account to log in with. `e2e/create-account.spec.ts` creates one through `/create`, with the seed phrase
check and without it, then signs out and in again with the passphrase. With no working operator the wallet of a signed-in
page cannot start and logs errors: such a test says `test.use({ operatorOffline: true })`, which accepts those
errors only. Pages are server-rendered, and what is typed before React runs can be lost: start from something only
the browser renders (the buttons and the form of `/login`) or wait for it.

`e2e/account.ts` holds the steps (`createAccount`: a new account on its dashboard, setup still to do;
`submitRestore`: the restore form, filled in and sent).
`e2e/onboarding.spec.ts` goes on from there through the setup wizard, also with the operator's info blocked
(`page.route`) until the merchant tries again. `completeSetup` is the wizard (sats unless told a currency), `createMerchant`
does both, and `e2e/create-payment.spec.ts` starts there; `createPaymentLink` (`e2e/payment.ts`) goes from the payments
page to the link of a new payment (`createItemsPayment` the same for a list of items, whose lines `expectItems`
checks; `createEuroPaymentLink` for a merchant who prices in euros). After a reload the key is gone: `unlock` answers the dialog, for a merchant and
for the admin.

**The admin** is the owner the setup saved the fees with (`e2e-owner`). `signInAsAdmin` (`e2e/admin.ts`) restores
the account through `/restore` and ends on `/admin/disputes`. Outside the pages, `asAdmin` (`e2e/admin-session.ts`)
signs requests as the admin, with the key `adminKey` gives: how a test puts back what it changed for the whole
gateway.

**Addresses.** `newArkadeAddress` (`e2e/operator.ts`) is a valid Arkade address of nobody's wallet, for a form
that asks for one.

**Outside the pages.** `e2e/api.ts`: `createApiKey` (through `/api-keys`, returns the secret), `createPaymentByApi`
(`POST /api/v1/payments` with it, return URLs filled in) and `runTick` (the [tick](lifecycle.md#the-tick)).
`sql` (`e2e/database.ts`) runs raw SQL on the run's database; sealed columns are ciphertext there.

The setup hands the tests what it drew for the run in `E2E_ADMIN_WORDS`, `E2E_ADMIN_PASSPHRASE`,
`E2E_CRON_SECRET` and `E2E_DATABASE_URL`; the app gets none of them. They are worth nothing after the run, and are
not to be printed all the same: type them with `fillSecret` (`e2e/account.ts`), whose error says no value.

**Wallet, docs, small screens.** `e2e/wallet.spec.ts` checks the Deposit and Withdraw dialogs (`e2e/wallet.ts`
opens them): the wallet starts only with the real operator, so it needs mutinynet and is skipped without a faucet
token, though it moves no sats. `e2e/docs.spec.ts` opens every page of the sidebar of `/docs`. `e2e/mobile.spec.ts`
checks that nothing is wider than a 360 px screen; `openFromMenu` opens the navigation sheet there.

<a id="paying"></a>

**Paying.** Ten files move real [test sats](#test-sats), 2,000 a payment, from a wallet the faucet filled (the `wallet`
fixture: one per file, with 10,000 sats for all its tests, which run in turn and wait for the faucet once):

- `e2e/pay-payment.spec.ts`: the merchant creates the payment, a customer without an account opens the link and pays the
  request the page shows; then the receipt (also after a reload), its PDF, its link back to the shop, and "Paid" and "Verified" in the merchant's browser.
- `e2e/refund.spec.ts`: the merchant refunds everything, or offers a part (a plain amount, or one of the items) that the
  customer accepts on the receipt. The money is then in the wallet of the receipt, as the customer's browser reads it
  from the network, and the merchant sees the status on the payment and in the list.
- `e2e/dispute.spec.ts`: the customer reports a problem, the three parties write in the chat (`reportProblem` and `say`,
  `e2e/dispute.ts`), and the admin splits the payment in a third browser; the customer's half is then in the receipt's wallet,
  and the admin's page, also loaded again, shows the verdict and the conversation of the closed dispute.
- `e2e/dispute-settled.spec.ts`: during the review the merchant refunds everything, or both agree on a part, which takes
  the dispute off the admin's list.
- `e2e/currency.spec.ts`, its last test: a payment of €50.00 (2,007 sats), its receipt in sats and in euros, and
  €20.00 of it offered back and accepted. The other tests of the file pay nothing: the price and the sats of the
  pay page, the oracle down, a gateway that alters the rate, and the receipt of a payment the gateway is made to
  call released, with and without the unit switch.
- `e2e/paid-receipt.spec.ts`: the receipt code opens the receipt in another browser, without the whole link, and from
  there a refund goes on to the customer's own wallet.
- `e2e/wrong-payments.spec.ts`: the customer pays 10 sats short, twice, or after the time to pay (moved into the past with
  `sql`, for that payment only); the short payment and the extra one are refunded.
- `e2e/wallet-money.spec.ts`: no payment, but 5,000 sats deposited into a merchant's wallet, then 2,000 withdrawn to
  another Arkade wallet or, with the operator's next batch, to a Bitcoin address. What proves each is the balance the
  receiving wallet reads (`expectBalance`, `e2e/wallet.ts`).
- `e2e/windows/deadlines.spec.ts` (`pnpm test:e2e:windows`, under twenty minutes, most of it waiting for the
  [profile's](#profiles) deadlines): with no tick, the merchant collects, the customer pays the merchant out or takes
  back a payment nobody decided on, and a renewal the operator charges for is refused.
- `e2e/lightning/lightning.spec.ts` (`pnpm test:e2e:lightning`): a customer pays an invoice of the pay page, which the faucet
  settles (`payInvoice`: its about 2,060 sats count towards the daily limit too), and one of 700 sats after a reload, and another with the page closed; an
  invoice the page can no longer follow is never called unpaid (no sats); a merchant withdraws to the invoice of another
  (`createLightningDeposit`, `e2e/wallet.ts`); a customer sends a refund on to Lightning. The swaps are the solver's, a third
  party: without its answer or a route these tests fail with no fault of the app. When the faucet did not say that it
  paid, its error is an annotation of the test in the report, and the page decides.

`createPaidPayment` (`e2e/payment.ts`) starts such a test from a paid payment, both browsers on their page of it. It
says `test.use({ mutinynet: true })`: the wallets reach the real operator, and any error they log fails it. The operator
and the explorer answer 429 to an address that asks too often, so runs one after the other can fail for that alone. These tests
take one to four minutes (those of `e2e/windows/` up to seven) and are **skipped without a faucet token**, so in CI too until the job gets one.

To save time in tests of other pages, a Playwright [setup project](https://playwright.dev/docs/auth) could create an account
the same way and save the browser state (none yet). The in-memory key is gone after every load, so such a test goes through the unlock dialog
([auth/keys-vault.md](auth/keys-vault.md)).

<a id="coverage"></a>

## What the tests cover

| File (`e2e/`)         | Covers                                                                                             | Needs            |
| --------------------- | -------------------------------------------------------------------------------------------------- | ---------------- |
| `home`                | the homepage and where its links lead                                                              |                  |
| `products`            | the three product pages, the header and the footer                                                 |                  |
| `docs`                | every page of the sidebar of `/docs`, the search, the API reference                                |                  |
| `create-account`      | `/create` with and without the seed phrase check, sign out, sign in                                |                  |
| `accounts`            | a wrong passphrase, several accounts on a device, removing one, the lock after 15 idle minutes     |                  |
| `restore`             | `/restore`: on another device, a key without an account, a typo in the words                       |                  |
| `onboarding`          | the setup wizard, also with the operator out of reach                                              |                  |
| `settings`            | the payout address, the defaults of new payments                                                   |                  |
| `api-keys`            | a key is shown once, takes payments, is revoked; items by API                                      |                  |
| `webhooks`            | signed deliveries, a retry, rotating the secret, turning them off                                  |                  |
| `currency`            | a payment in euros: its sats, no rate, an altered rate, the unit switch; paid and part refunded    | the last: sats   |
| `create-payment`      | a new payment and its link, opened by a customer                                                   |                  |
| `manage-payments`     | a list of items, cancelling a link, searching, filters and pages                                   |                  |
| `unsafe-links`        | the pay page refuses links, orders, contracts, addresses and reviewers that are not the right ones |                  |
| `admin-access`        | who gets into the admin's pages                                                                    |                  |
| `admin`               | the fee, suspending and restoring a merchant                                                       |                  |
| `mobile`              | nothing is wider than a 360 px screen (webhook deliveries only as an empty list)                   |                  |
| `wallet`              | the Deposit and Withdraw dialogs                                                                   | mutinynet, token |
| `other-device`        | an unpaid payment continues on another device with its receipt code, never with a receipt link     | mutinynet, token |
| `pay-payment`         | a payment, its receipt and PDF, "Paid" at the merchant's                                           | sats             |
| `refund`              | a refund of everything, of an amount, of an item                                                   | sats             |
| `dispute`             | a problem reported, the chat of three, the verdict                                                 | sats             |
| `dispute-settled`     | a dispute the merchant and the customer end themselves                                             | sats             |
| `paid-receipt`        | the receipt on another device (code, receipt link), locked again, and a refund sent on from it     | sats             |
| `wrong-payments`      | paid short, twice, late                                                                            | sats             |
| `wallet-money`        | a deposit, a withdrawal on Arkade and one to a Bitcoin address                                     | sats             |
| `captures`            | no test: retakes the [screens of the public site](#captures), only with `CAPTURE=1`                | sats             |
| `windows/deadlines`   | what anyone may do once the deadlines pass, and a renewal refused for its fee                      | sats, profile    |
| `lightning/lightning` | paying with Lightning, a withdrawal and a refund to a Lightning invoice                            | sats, profile    |

"Token" is the faucet's: without it these files are skipped, also those that move no sats. The files that pay take
most of a run's time.

**What a run takes** (measured on 2026-12-28, a developer's machine): about 5 minutes for the default files that
need no token, one at a time. With the token, 27 minutes for the default profile, 18 for `windows` and 6 for
`lightning`, and about 94,000 sats in all, of the [1,000,000](#test-sats) the faucet gives in any 24 hours.
Tests run one at a time when there is a faucet token, as the operator, the explorer and the solver limit an
address, and two at a time without it (`playwright.config.ts`; `--workers` overrides it).

**Not covered.** A renewal that succeeds and **Refresh balance**: the operator renews for free only a coin that is
about a day old, and the wallet offers the refresh 3 days before the coin expires, while a test's coins are minutes
old (`windows/deadlines` covers what **Renew now** answers then). The legacy co-signed release (**Get paid now**)
needs contract version `v1`, which no new payment uses. The mobile app's signed reads have database tests of their own.
Of Lightning: a failed send that comes back, `recover`, and paying a Lightning address
([limits](checkout/lightning.md#known-limits)). The admin's wallet (`/admin/wallet`) signed in as the admin; the
"attention" filter of the disputes; verdicts other than 50-50. Of the pay page, the stages `storage`, `swapped`,
`already-paid`, `stranded` and `unconfirmed` ([checkout.md](checkout.md#page)).

<a id="known-faults"></a>

## Known faults

The tests found these faults of the app, still open on 2026-12-28. Those with a test are written as `test.fixme`,
with what should happen: **when you fix one, turn it into a test**, as the comment above it says. Until
then the docs of these pages describe the intended behaviour.

| `test.fixme`                                                     | Expected                                                  | Actual                                                                                                | Cause                                                                                                                                            |
| ---------------------------------------------------------------- | --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `windows/deadlines`: the merchant's open page follows the payout | **Claim now** opens at its date, then "Paid out just now" | disabled until a reload; the button goes away before the text shows (**Renew now** has the same code) | two: the button reads the clock once, as it is mounted; and the button is unmounted when the refetch removes the coin, and its text with it      |
| `windows/deadlines`: the customer is told that nobody decided    | no mention of a decision, and "Sent just now"             | "The reviewer decided…", and the button goes away before the text shows                               | `src/components/payment-page.tsx` does not pass the view's `verdict` on, and `receiptHeroText` takes none; the missing text: as in the row above |

Without a test of their own:

- An open receipt still says "Under review" after the verdict, until a reload.
- **Max** to a Bitcoin address offers the whole balance, which leaves nothing for the operator's fee (0.2 %): the
  SDK should refuse it after the confirmation. The refund wallet of the pay page offers the same amount and names no
  fee. Read in the code, not run.
- The review of a withdrawal to a Bitcoin address says that there is a fee, not how much.
- The customer's **Pay the merchant now** answers "Paid out to your wallet".
- An unknown page under `/docs` answers HTTP 200.
- An account that locks while its wallet is at work logs "The wallet is locked" errors in the console.

<a id="captures"></a>

## Captures for the public site

`e2e/captures.spec.ts` is no test: it retakes the dashboard's screens in `public/landing/dashboard-*.png`, with a
made-up shop and two real payments of test sats. It is skipped unless `CAPTURE=1` is set (PowerShell:
`$env:CAPTURE = "1"`). **Look at the three files** afterwards, and update their sizes in
`src/components/landing/screenshot.tsx` if they changed.

```bash
CAPTURE=1 pnpm test:e2e captures
```

<a id="test-sats"></a>

## Test sats

A test that really pays needs sats on mutinynet. They come from the public
[faucet](https://faucet.mutinynet.com), over the HTTP API that
[mutinynet-cli](https://github.com/benthecarman/mutinynet-cli) uses (`scripts/lib/faucet.ts`; the CLI itself is not
needed).

```bash
pnpm faucet login                  # once: a code to enter on GitHub
pnpm faucet check                  # proves it works: funds a new wallet and pays from it
pnpm faucet limits                 # what is left of the day
pnpm faucet send <address> [sats]  # to a tb1… address; for the app's wallet: Deposit, Bitcoin network
```

In a test or a setup (`scripts/lib/test-wallet.ts`):

```ts
const wallet = await createFundedWallet(); // a new key with 20,000 sats
await wallet.pay(address, 2_000); // the address the pay page shows
await wallet.close();
```

- **Token.** `FAUCET_GITHUB_TOKEN`, from the environment (a secret in CI) or from `.env.e2e.local`, where `login` writes
  it (ignored by git, not read by Next). Only a token of the faucet's own GitHub app works, not a personal access token.
  It can read the email addresses of the GitHub account: prefer a dedicated one. `appEnv` does not pass it to the app.
- **Limit.** 1,000,000 sats in 24 hours, per GitHub account and per IP address (CI runners share theirs).
- **One wallet, one payer at a time.** Tests run in parallel: give each worker its own wallet, or open one again with
  `openTestWallet(privateKey)` and pay in turn. Two payments at once may pick the same coin.
- **About a minute.** The faucet pays on-chain and the sats enter Arkade with the operator's next batch (46 s
  measured): the `wallet` fixture has a limit of its
  own for it. The faucet also has `/api/arkade`, which would be
  immediate, but on 2026-12-27 it answered "pending" and nothing arrived, so it is not used.
- **Errors** start with `Mutinynet faucet:`. A request that may have paid is never sent again: `createFundedWallet`
  waits up to three minutes for the coins instead.
- **The browsers must reach mutinynet too**: `test.use({ mutinynet: true })`, [above](#paying). The explorer stays
  stubbed, so a wallet in a browser sees no on-chain deposits.

## CI

The `e2e` job of `.github/workflows/ci.yml` installs Chromium with its system libraries, runs the tests with one
worker and one retry, and uploads the report when they fail.
