# Browser tests (cross-cutting)

`pnpm test:e2e` opens the app in a real browser with [Playwright](https://playwright.dev/docs/intro). It needs
no `.env`, no running database and no Arkade operator. (`pnpm e2e:happy` and `pnpm e2e:dispute` are
something else: scripts that move test sats on mutinynet, [lifecycle.md](lifecycle.md#end-to-end-check).)

```bash
pnpm test:e2e:install                  # once, and after a Playwright update: downloads Chromium
pnpm test:e2e                          # everything
pnpm test:e2e home                     # the files whose path matches "home"
pnpm test:e2e -g "opens an account"    # the tests whose title matches
pnpm test:e2e home --headed            # watch it
pnpm test:e2e home --debug             # step through it with the inspector
pnpm exec playwright show-report       # the last run's HTML report
```

A failed test leaves a screenshot and a trace (DOM snapshots, console, network, step by step) in
`test-results/` and in the report; `pnpm exec playwright show-trace <trace.zip>` opens one alone. The app's own
output is in `antigone-pay-playwright-next.log` in the system's temporary directory.

## How the app starts and stops

`playwright.config.ts` runs `e2e/global-setup.ts` once per run, always with a new stack:

1. it stops if one of its two ports is taken;
2. an embedded Postgres starts in a temporary directory and gets every migration;
3. `next dev` starts with its own build directory, `.next-playwright/`, so a developer's `next dev` can keep
   running, and the tests begin once it answers from the database.

| What     | Port | Variable that moves it |
| -------- | ---- | ---------------------- |
| App      | 3300 | `E2E_APP_PORT`         |
| Postgres | 5440 | `E2E_DB_PORT`          |

**Environment.** The app gets only what `appEnv` (`scripts/lib/app-stack.ts`) and the setup put together: a few
system variables of the shell, secrets drawn for the run, and an empty value for every other variable
`.env.example` names. The empty values matter: Next and the Prisma CLI also read the checkout's `.env` files,
which may point at a real database, but never over a variable that is set. **A new variable must be in
`.env.example`**, or a developer's value reaches the tests. The operator URL points at a port nobody listens on.

**Stopping.** The setup returns the function that stops both and deletes the database directory; it runs after a
failed run too. On Ctrl+C the same is done as the process exits. On Windows it can take half a minute (`taskkill`
walks the process tree). Only killing the Playwright process itself from outside leaves the two running: the next
run then says which port is taken. The "SYNCHRONOUS TERMINATION NOTICE" at the end of a run comes from the
`embedded-postgres` package and is harmless: the database has already stopped. This is a global setup and not
Playwright's `webServer` because on Windows `webServer` kills its command outright, leaving behind the database
directory and the lines `next dev` adds to `tsconfig.json`.

The first run compiles the app and takes about a minute, later ones about half of it. Fonts come from Google at
the first compile (`next/font`), so that one needs the internet.

## Writing a test

Files are `e2e/<what>.spec.ts`. Import `test` and `expect` from `./test`, not from Playwright: that `test` also
fails when the page throws, logs a console error or breaks the Content-Security-Policy
([security-headers.md](security-headers.md)). Find elements by role and accessible name. Tests share one
database and run in parallel locally, so each creates the data it needs and counts on no empty table.

It runs a development build: the policy also allows `'unsafe-eval'` and local connections, and the report-only
policy is not sent.

**Signed-in tests** (none yet). There is no password to type: the session comes from a signature by a key that
lives encrypted in the browser. A Playwright
[setup project](https://playwright.dev/docs/auth) could create an account through `/create` and save the browser
state for the others. The in-memory key is gone after every load, so such a test goes through the unlock dialog
([auth/keys-vault.md](auth/keys-vault.md)). For the admin, `global-setup.ts` must keep the private key whose public
key it passes as `ADMIN_PUBKEY` (now drawn and dropped). The wallet, and saving a payout address, also need an
operator: a local one, or mutinynet through `NEXT_PUBLIC_ARK_OPERATOR_URL` in the setup.

## CI

The `e2e` job of `.github/workflows/ci.yml` installs Chromium with its system libraries, runs the tests with one
worker and one retry, and uploads the report when they fail.
