# Denial of service: the layers (cross-cutting)

What stands between an anonymous client and the database, the operator and the bill. Each layer
assumes the one before it can be passed.

## 1. Platform (Vercel), to be enabled by the owner

Nothing in the repository configures these, and no code calls the Vercel API. Recommended settings,
in the project's dashboard:

- **Firewall → DDoS mitigation** is on by default: leave it on. Keep **Attack Challenge Mode** for
  an attack in progress only: it challenges everything that is not a known bot or a browser, so
  `/api/v1/*` (merchants' servers), the mobile app's `/api/*` calls and `/api/internal/*` need a
  bypass rule first.
- **Firewall → Rules**, rate limit by IP, answering 429. As many as the plan allows, in this order
  (start each in **Log**, then enforce):
  1. path starts with `/api/auth/`: 60 requests per minute (NextAuth's credential callback has no
     limit of its own);
  2. path starts with `/api/`, method not `GET`: 120 per minute;
  3. path starts with `/api/`: 600 per minute;
  4. everything else: 1,200 per minute.

  Never `challenge` an `/api/` path: the callers are scripts, the app and `fetch`.

- **Firewall → Bot management**: Bot Protection in **Log** only (a challenge would break API
  clients); **AI Bots** on deny if the owner does not want the docs crawled.
- **Settings → Billing → Spend Management** (paid plans): a monthly budget with notifications, and
  decide whether reaching it pauses production (a pause also stops the scheduled jobs).
- **Observability**: an alert on the rate of 429 and 5xx answers.

In front of the database, the owner should also set a statement timeout on the database role
(`ALTER ROLE <role> SET statement_timeout = '15s'`), which works with a transaction pooler, unlike
the startup parameter ([data.md](data.md#connections)).

## 2. Request budgets (`src/lib/auth/rate-limit.ts`)

Fixed windows in two layers: a Map in each instance (free; refuses a flood without a query, at most
10,000 keys) and a `rate_limit` row shared by all instances, one atomic upsert per request
(`consumeRateLimit`, to be `await`ed). The key is stored as its sha256. A refusal by the shared row
is remembered in the instance until the window ends.

**Every bucket fails open** to the instance's own budget when the row cannot be read or written
within 1 s. All limited routes need that database to do anything costly, so failing closed would
protect nothing and would turn a database hiccup into an outage of login, registration and
checkout.

The client is `clientIp` (`src/lib/auth/client-ip.ts`): on Vercel the platform's
`x-vercel-forwarded-for`, else `x-real-ip`, else the **last** `x-forwarded-for` hop; an IPv6
address counts as its /64. Behind another host, the proxy must overwrite `x-real-ip` or append to
`x-forwarded-for`.

| Bucket                                                       | Per minute | Key                     | Shared |
| ------------------------------------------------------------ | ---------- | ----------------------- | ------ |
| login challenge                                              | 10         | IP                      | yes    |
| `signedRoute` buckets ([auth/flows.md](auth/flows.md))       | per route  | IP                      | yes    |
| payment creation (API, dashboard)                            | 60 / 30    | merchant                | yes    |
| `/api/v1/*`, before the key is looked up                     | 600        | IP                      | yes    |
| `GET /api/pay/[id]`                                          | 240        | IP                      | yes    |
| `GET /api/pay/[id]/refund-offer`                             | 60         | IP                      | yes    |
| `GET`/`POST /api/pay/[id]/sync`                              | 30         | IP (payment without IP) | yes    |
| `GET /api/public/config` (cached, so no shared row)          | 120        | IP                      | no     |
| `GET /api/public/rates` (cached, so no shared row)           | 120        | IP                      | no     |
| `GET /api/docs/search` (no database; query ≤ 300 characters) | 120        | IP                      | no     |

## 3. Caching

| Response                                | `Cache-Control`                                             | Why                                                                                                                                                               |
| --------------------------------------- | ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/public/config`                | `public, max-age=0, s-maxage=60, stale-while-revalidate=60` | The same for everyone. Each instance also reuses its read for 30 s. A fee change shows within about 2.5 minutes; a payment's own fee settings travel in its view. |
| `GET /api/public/rates`                 | `public, max-age=0, s-maxage=10`; `no-store` when empty     | DIA's signed quotes, the same for everyone and verified by the browser. No `stale-while-revalidate`: an old price is useless. An empty answer is not kept.        |
| `GET /api/pay/[id]`, refund offer, sync | `no-store`                                                  | The page reads them right after the buyer's own action (registration, release, report, the flip to `paid`); a CDN copy could not be purged.                       |
| session `GET`s                          | `no-store`                                                  | Private.                                                                                                                                                          |

## 4. Budgets on each request

- Request bodies of signed routes are capped (32 KiB by default); lists are paged (20 a page,
  `page` ≤ 10,000, `search` ≤ 128 characters); the API key list stops at 100.
- DIA's RPC (`DIA_RPC_URL`): at most one read per symbol every 10 s across all instances, whoever
  asks (`oracle_quote.claimed_at`), so no traffic reaches its request limit. The read and the wait for
  another instance's read end within 3 s; a caller's total, a slow database included, within 3.5 s (a query
  it left behind runs to the database's own timeout). Callers of one instance share one read per symbol, and
  an instance that found nothing answers so for 1.5 s without a query (`src/lib/backend/rates.ts`,
  [checkout/rates.md](checkout/rates.md#reading-dia)).
- Operator `GET /v1/info`: 8 s timeout, reused for 60 s by the server. Indexer reads: 20 s.
- Database: pool of 10 per instance, 10 s to connect, 15 s per query
  ([data.md](data.md#connections)).
- Rows that anonymous requests create are bounded in time by `GET /api/internal/prune`
  ([lifecycle.md](lifecycle.md#the-prune-job)).

## Not covered

- A distributed flood (many addresses) is only stopped by the platform layer.
- `/sync` of one payment from many addresses reads the indexer each time.
- `/api/v1/payments` and the login challenge read their JSON body before validating it (the
  platform caps a body at 4.5 MB).
