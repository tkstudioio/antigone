# Security headers (cross-cutting)

Every response carries the browser security headers built by `securityHeaders()`
(`src/lib/security-headers.ts`, unit-tested) and set by `headers()` in `next.config.ts`. They are fixed at
build time, like the `NEXT_PUBLIC_*` values they read. `src/proxy.ts` sets none.

| Header                                | Value                                                                                                              |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `Content-Security-Policy`             | below                                                                                                              |
| `Content-Security-Policy-Report-Only` | the stricter policy we want (below); not in development                                                            |
| `Referrer-Policy`                     | `no-referrer` on `/pay/*` (the address is the payment link), else `strict-origin-when-cross-origin`                |
| `Permissions-Policy`                  | `camera=(self)` for the receipt code scanner; microphone, location, payment and devices are off                    |
| `Strict-Transport-Security`           | two years, this host only: add `includeSubDomains` once every subdomain of the domain is HTTPS. Not in development |
| `X-Content-Type-Options`              | `nosniff`                                                                                                          |
| `X-Frame-Options`                     | `DENY` (browsers without `frame-ancestors`)                                                                        |

`X-Powered-By` is off (`poweredByHeader: false`).

## Content security policy

Enforced: everything from this origin only; no plugins, no framing, no `<base>` or form to another origin,
no inline event handlers (`script-src-attr 'none'`), no `eval` (development needs it), scripts only from this
origin or inline.

`connect-src` lists the app, the operator (`NEXT_PUBLIC_ARK_OPERATOR_URL`) and the origins in
`EXTERNAL_ORIGINS`: the SDK's Esplora and, with Lightning on, the solver registry
(`NEXT_PUBLIC_LN_REGISTRY_URL` replaces the default). **Another network, or a dependency that calls a new
origin, needs its origin added there**, or the browser blocks the call.

Two gaps, which the report-only policy lists as violations in the browser console (there is no report
endpoint):

- **Inline scripts are allowed** (`script-src 'unsafe-inline'`). Next writes inline scripts into the
  prerendered shells. A nonce would need every page rendered per request and does not work with partial
  prerendering (`cacheComponents`); Next's hash option (`experimental.sri`) covers script files, not inline
  ones. So the policy stops scripts from other origins and injected event handlers, not an injected
  `<script>`. Every page reports this, by design, until that changes.
- **With Lightning on, any `https:` and `wss:` origin can be reached.** A Lightning address is resolved at
  its own domain, and the solvers' relays come from the registry. Closing it needs a proxy for the
  addresses and pinned relays. The report-only policy keeps the known list.
