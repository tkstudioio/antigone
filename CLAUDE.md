# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

> **HARD RULE — English only.** Everything you _write_ — code, comments, identifiers, documentation,
> file content — must be in **English**, no exceptions. You may _converse_ with the user in the
> language they use, but every produced artifact is English-only.

## Project

Antigone Pay (working name) — a Stripe/SumUp-like payment gateway on **Arkade** (Bitcoin layer 2).
Merchants add "pay with Bitcoin" through a REST API and a hosted checkout page; every payment sits in
its own Arkade covenant contract whose spending rules (payee, amounts, dispute window, gateway fee)
are enforced by the script. The gateway never holds funds or private keys, and a malicious or
compromised gateway server can at worst refuse service.

The rule that wins every trade-off: **self-custody, transparency, no trust in the gateway** — the
server never trusts the client, and the client never trusts the server for anything about funds.

Design spec: `docs/superpowers/specs/2026-12-05-arkade-payment-gateway-design.md` (actors and keys,
the payment contract, flows, data model, risks R0–R4 to retire in the phase-0 spike — R0, SDK
support for compiler 0.1.0 artifacts, blocks everything else).

Status: Phase 1 (merchant onboarding) done — passwordless auth, signed merchant settings and webhook
(verified in the browser against the browser's own key), API keys. Phase 2 done: payments API, hosted checkout and receipt with client-side contract verification, the
merchant payments UI, watcher/tick/renewal jobs, webhooks and the mutinynet e2e (spike:
`docs/contract/spike-findings.md`; SDK pinned to 0.5.20). Phase 3 (admin UI: fee, merchants, disputes) and Phase 4 (disputes: buyer opens, E2E chat,
signed arbiter verdict, `pnpm e2e:dispute`) are built; all four phases are merged into `main`. Payment links
(dashboard "New payment" with a QR, link lifetime per merchant/payment, a 10-minute pay window from the
buyer's "Pay {amount}" click, cancel an unopened link) are merged too, and so are the UI rebuilt on
`@tkstudio/design-system`, line items with per-item refunds, the signed API for the mobile app (signer
`merchant`), the landing page, and Lightning for buyers on the pay page (behind
`NEXT_PUBLIC_LIGHTNING_ENABLED`: paying with Lightning, and sending the refund wallet to Lightning;
known limits in `docs/checkout/lightning.md`). Prices in dollars and euros are built behind
`NEXT_PUBLIC_FIAT_PRICING_ENABLED` and left out of the public docs (`docs/checkout/rates.md`). The app is built by porting from Antigone (see below).

### Planned structure

Domains are route groups under `src/app/`, each paired with its API routes and backend logic:

- **`(auth)`** — passwordless merchant/admin auth (Schnorr challenge–response, key derived in the browser).
- **`(checkout)`** — hosted pay page `/pay/[id]`, also the receipt after payment.
- **`(merchant)`** — merchant dashboard: payments, payout address, webhook, API keys.
- **`(admin)`** — owner area: disputes with E2E chat and verdict, fee percentage, merchants.

The **public site** is the route group `(site)` (no session, no API; sections in `src/components/landing/`,
navigation in `site-links.ts`). It speaks to **merchants**: the homepage `/` sums up the whole (`WaysToSell`:
at the counter, with a link, on your website; then Lightning, protection and FAQ, explained only here) and sends
each to the page of one product: `/products/dashboard`, `/products/api` (persuades; the manual is `/docs`) and
`/products/app` (merchants first, then their customers; the app is in closed alpha, by our invitation only). Its
screens (`Screenshot`, `WindowScreenshot`, files in `public/landing/`) are real captures of the iOS app, the pay
page and the dashboard: retake them when those screens change (dashboard: `docs/testing.md#captures`). The
Lightning texts describe the pay page with `NEXT_PUBLIC_LIGHTNING_ENABLED=true`, so publish them only where that
flag is on.

Request path (same as Antigone): thin server-component **page** → client **table/component**
(`src/components/`) → **hook** (`src/hooks/`) using the `backend` axios client → **API route**
(`src/app/api/`) → **backend module** (`src/lib/backend/query-*.ts` reads, `mutations-*.ts` writes)
→ Prisma (`src/db/`). Mutations are signed (`postSigned` → `signedRoute`); reads and writes share Zod
schemas in `src/validators/`. Public merchant API under `/api/v1/` (API-key auth).

## Antigone (source project)

Antigone lives in the sibling folder `../antigone` (marketplace with Arkade escrow). Much of this
project is ported from it — before building auth, signing, E2E chat, client-side verification,
storage or UI, **read the Antigone implementation and docs first** and port instead of rewriting:

- Orientation: `../antigone/CLAUDE.md`; flow docs: `../antigone/docs/README.md` (3-level map).
- What to port and what not: section 9 of the design spec.
- Antigone uses `@arkade-os/sdk` 0.4.x: a reference for ideas, **not for APIs** (this project
  requires SDK ≥ 0.5.8 for Arkade Script covenants).

## Documentation

Same 3-level layout as Antigone: this file (L1) keeps orientation; **L2** files `docs/<domain>.md`
carry pages, entities and `resource→endpoint→backend` tables; **L3** files `docs/<area>/*.md` carry
the mechanics. Planned: `auth.md`, `checkout.md`, `merchant.md`, `admin.md` and cross-cutting
`contract.md`, `crypto.md`, `data.md`, `lifecycle.md`, `glossary.md`. Create each one when its domain
is built, and reference it here as `docs/<file>.md` (a plain path, not an `@` import: imports load the whole file into every session; read the file when the task touches its domain). Built so far: `docs/auth.md`, `docs/merchant.md`, `docs/admin.md`, `docs/checkout.md`,
`docs/wallet.md`, `docs/contract.md`, `docs/lifecycle.md`, `docs/data.md`, `docs/crypto.md`, @docs/glossary.md (the one import: always loaded), `docs/security-headers.md` (CSP and the other browser headers) and `docs/ddos.md` (rate limits, caching, timeouts and the
platform firewall settings). L3 merchant-facing: `docs/merchant/webhooks.md` (webhook events,
signature, retries, `verifyPaymentEvent`); `docs/crypto/chat.md` (E2E dispute chat); `docs/contract/dispute.md` (the dispute path end to end);
`docs/checkout/lightning.md` (paying with Lightning); `docs/checkout/rates.md` (the exchange rate of a priced
payment).

**Integration docs (external developers)** are a separate, public section of the app at **`/docs`**
(Fumadocs): MDX guides in `content/docs/` (sidebar order in `meta.json` files; ```mermaid blocks
render), the route `src/app/(docs)/docs/`, the loader `src/lib/docs/source.ts`, MDX components in
`src/components/docs/`. The API reference pages under `/docs/api` are generated from
`public/openapi.json` (OpenAPI 3.1, also served at `/openapi.json`), which `pnpm docs:openapi`
builds from the request validators (`src/validators`) and the DTO-pinned response schemas
(`src/lib/openapi/schemas.ts`, compile-time equal to the route types). `src/lib/openapi/routes.ts`
is the inventory of every `src/app/api` route; `pnpm docs:openapi --check` and `pnpm test` fail when
a route file, a method or the spec drifts. When you change an integrator-facing route, a DTO, a
webhook, the payment lifecycle or the merchant UI, update `content/docs/` and run
`pnpm docs:openapi` in the same change.

**Always update the documentation.** Whenever you change a flow — pages, API endpoints, backend
functions, hooks, the payment lifecycle, or anything else the docs describe — update the relevant file
**at the right level** in the same change. Code and docs must never drift.

## Commands

```bash
pnpm dev              # Next dev server
pnpm build            # prisma generate + migrate deploy + next build (needs DATABASE_URL)
pnpm test             # vitest unit project (*.test.ts, excluding *.db.test.ts)
pnpm test:db          # vitest db project (*.db.test.ts); boots a throwaway embedded Postgres on :5434 (TEST_DB_PORT overrides)
pnpm test:e2e         # Playwright browser tests (e2e/*.spec.ts): own Postgres :5440 + next dev :3300; once before: pnpm test:e2e:install (docs/testing.md)
pnpm test:e2e:windows   # the browser tests of the deadlines, with short windows; needs test sats (docs/testing.md#profiles)
pnpm test:e2e:lightning # the browser tests of Lightning, with its flag on; needs test sats
pnpm faucet           # test sats on mutinynet from the public faucet: login (once), limits, send, check (docs/testing.md)
pnpm db:start         # local dev Postgres (embedded, no Docker): data in .pgdata/, port 5433, foreground
pnpm db:migrate:dev   # prisma migrate dev (create/apply a migration locally)
pnpm db:generate      # prisma generate
pnpm contract:compile # compile contracts/*.ark into the committed artifacts (see contracts/README.md)
pnpm e2e:happy        # mutinynet end-to-end: own Postgres :5436 + next dev :3200, needs funded test keys (E2E_KEYS)
pnpm e2e:dispute      # mutinynet dispute path (arbitrate + fallback): Postgres :5438 + next dev :3202, needs funded test keys
pnpm secrets:reencrypt # re-encrypt what is encrypted at rest after rotating AT_REST_KEY (dry run; --apply writes; docs/data.md)
pnpm docs:openapi     # regenerate public/openapi.json (the /docs API reference); --check verifies it and the route inventory
pnpm lint             # ESLint (flat config, eslint.config.mjs)
pnpm format           # prettier --write . (also runs on staged files via lint-staged/husky)
```

Node `v22.22.2` (`.nvmrc`). Package manager: **pnpm only** (pinned via `packageManager`; settings live
in `pnpm-workspace.yaml`, not in `package.json`). Dependency build scripts are blocked unless listed
under `allowBuilds`. Git hooks (husky): pre-commit runs `lint-staged`, pre-push runs `pnpm lint`.

## Conventions

- **Arkade SDK only** for everything Bitcoin (`@arkade-os/sdk` ≥ 0.5.8; covenants written in `.ark`
  and compiled with `arkadec` 0.1.1 (`@arkade-os/compiler`) — see the Arkade contract skills; the
  payment covenant and its artifacts live in `contracts/`, never hand-edit an artifact). **Before changing a
  `.ark` file archive the committed artifacts** to `contracts/archive/v<N>/` (payments pin their contract
  version; browsers verify and spend each with its own version's bundled artifacts,
  `docs/contract.md#contract-versions`). Use current
  Arkade terminology (operator, batch swap, Arkade address, Arkade transaction).
- **Funds are always integer satoshi**, displayed as `"1,234 sats"` via `formatPrice()`; a price may be integer
  cents of USD or EUR (`docs/checkout/rates.md`). Never floats.
- Network: mutinynet operator `https://mutinynet.arkade.sh`, emulator
  `https://emulator.mutinynet.arkade.sh`. Mainnet later, behind config.
- Frontend: authoritative skill `.claude/skills/fe-patterns/SKILL.md` — read it before building any
  page, table or hook.
- Commits: Conventional Commits via the `conventional-commit-message-generator` skill. **Never** add
  AI co-author trailers (`Co-Authored-By: Claude …`, `Generated with …`) to commits or PRs. Never push.

## .claude tooling

- `agents/` — `planner` (writes `.claude/tasks/<slug>.md`), `developer` (executes a task file),
  `versioner` (commit + version bump, never pushes, requires confirmation).
- `skills/fe-patterns` — frontend conventions (rigid).
- `skills/{design-system,tanstack-query,react-hook-form,conventional-commit-message-generator}` — domain skills.
- `skills/{arkade-product,writing-arkade-contracts,covenant-viz,arkade-contract,arkade-product-ui,arkade-regtest}`
  — Arkade contract workflow, in that order (from `arkade-os/skills`, SDK ≥ 0.5.8, `arkadec` 0.1.1;
  the vendored skills still say 0.1.0).
- `skills/arkade` — frozen copy of the retired upstream SDK guide (wallet, Lightning, swaps,
  terminology); predates SDK 0.5, verify APIs before use.
- Vendored third-party skills (`neon`, `neon-postgres` and the `arkade-os/skills` set) are tracked in
  `skills-lock.json`: update them with `pnpm dlx skills update -p`, do not hand-edit.
- `tasks/` — planner output (gitignored). `tasks/_antigone/` holds Antigone's untrusted-server
  roadmap (already implemented there), kept as reference.

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
