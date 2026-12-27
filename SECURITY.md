# Security policy

Antigone Pay handles payments, so security reports are welcome and taken seriously.

## Status

The project is an **alpha on mutinynet** (a Bitcoin test network). It has not had an external
audit. Do not use it with real funds.

## Reporting a vulnerability

**Do not open a public issue for a security problem.**

- Email **contact@tkstudio.io** with the subject `Security: Antigone Pay`, or
- use GitHub's private vulnerability reporting on this repository (**Security → Report a
  vulnerability**), when it is enabled.

Please include what you found, where (file, endpoint or screen), how to reproduce it and what an
attacker gains. A proof of concept helps; test only against your own accounts and test funds.

You should get an answer within 5 working days. Please give us reasonable time to fix the problem
before you publish it. There is no bug bounty at this stage; reporters are credited if they wish.

## What matters most

The design rule is **self-custody and no trust in the gateway**: the server never holds a key that
moves funds, and browsers verify every contract themselves. Reports that break that rule are the
most valuable, for example:

- a way for the gateway, a database writer or a third party to redirect, lock or take funds;
- a contract the browser accepts that pays another party, amount, arbiter or operator;
- a signed request that can be forged, replayed or accepted from the wrong signer;
- access to another merchant's payments, API keys or webhook secret;
- leaks of private keys, receipt codes or seed phrases.

Known limits are written down in the docs (`docs/contract.md`, `docs/checkout.md`,
`docs/merchant.md`); a report that restates one of them is still welcome if it shows a new impact.

## Out of scope

- The Arkade operator and the `@arkade-os/*` packages: report those to the Arkade project.
- Findings that need a compromised device or browser of the victim.
- Rate-limit or denial-of-service findings without a concrete impact on funds or other users.
