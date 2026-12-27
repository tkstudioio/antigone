# Antigone Pay

A payment gateway for Bitcoin on Arkade (a Bitcoin layer 2). Merchants add
"pay with Bitcoin" through a REST API, payment links and a hosted checkout page.

Every payment sits in its own Arkade covenant contract. The contract's script, not the gateway,
decides who can be paid: the merchant, the buyer's refund address, and the gateway fee. **The gateway
never holds funds or private keys.** A malicious or compromised gateway server can at worst refuse
service.

> **Status: alpha, mutinynet only.** This runs on a Bitcoin test network and has not had an external
> audit. Do not use it with real funds.

> **Source-available, not open source.** The code is public so that anyone can read and check it.
> You may not use, copy, modify or redistribute it: see [LICENSE](LICENSE).

## How it works

1. The merchant creates a payment (API, or **New payment** in the dashboard) and gets a link.
2. The buyer opens the link and clicks **Pay**. Their browser creates a key, registers it, and
   **verifies the contract the server built** before showing anything to pay.
3. The buyer pays. The coin is held by the contract for a protection period (7 days by default).
4. During that period the buyer can report a problem (an independent arbiter decides). The merchant can
   refund, in full or in part.
5. After the period, anyone can submit the payout: its outputs are fixed by the contract.

Keys are derived in the browser and never reach the server. Every request that changes something is
signed by the key of who asks for it, and the other party's browser re-verifies those signatures
instead of trusting the database.

## What is in this repository

| Path            | Contents                                                                    |
| --------------- | --------------------------------------------------------------------------- |
| `src/app/`      | The Next.js app: checkout, merchant dashboard, admin area, API routes       |
| `src/lib/`      | Contract derivation and verification, spend builders, signing, the watcher  |
| `contracts/`    | The covenant sources (`.ark`), compiled artifacts and every earlier version |
| `prisma/`       | Database schema and migrations (PostgreSQL)                                 |
| `content/docs/` | The integration guide served at `/docs`                                     |
| `docs/`         | Internal documentation: flows, data model, cryptography, lifecycle          |
| `scripts/`      | Local database, contract compiler, end-to-end runs on mutinynet             |

Where to start reading:

- [docs/contract.md](docs/contract.md): the payment contract and what each browser verifies.
- [docs/lifecycle.md](docs/lifecycle.md): how a payment's status moves.
- [docs/crypto.md](docs/crypto.md): every key and signature, and who checks what.
- [contracts/README.md](contracts/README.md): the covenant, function by function.

The mobile app (wallet, pay, point of sale) lives in a separate repository.

## Development

For maintainers. Requirements: Node `22.22.2` (`.nvmrc`) and pnpm (pinned in `package.json`).

```bash
pnpm install
cp .env.example .env    # then fill in the secrets, see below
pnpm db:start           # embedded Postgres on :5433, runs in the foreground
pnpm db:migrate         # in another terminal
pnpm dev                # http://localhost:3000
```

Values to set in `.env`:

| Variable          | How to get it                                                               |
| ----------------- | --------------------------------------------------------------------------- |
| `NEXTAUTH_SECRET` | `openssl rand -base64 32`                                                   |
| `CRON_SECRET`     | `openssl rand -base64 32`                                                   |
| `AT_REST_KEY`     | `openssl rand -base64 32` (exactly 32 bytes)                                |
| `NEXTAUTH_URL`    | `http://localhost:3000`                                                     |
| `ADMIN_PUBKEY`    | `DERIVE_MNEMONIC="…" DERIVE_PASSPHRASE="…" pnpm derive:pubkey` (public key) |

Never reuse development secrets in production, and never commit a `.env` file.

Checks:

```bash
pnpm lint
pnpm test                  # unit tests
pnpm test:db               # database tests, on a throwaway Postgres
pnpm docs:openapi --check  # the API reference matches the routes
pnpm e2e:happy             # full lifecycle on mutinynet (needs funded test keys)
```

## Security

Please report vulnerabilities privately: see [SECURITY.md](SECURITY.md).

## License

Copyright © 2026 TKStudio. All rights reserved. Source-available for inspection only:
[LICENSE](LICENSE).
