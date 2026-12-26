// The browser security headers of every response, set by `next.config.ts` (docs/security-headers.md).
// Imports nothing: the config is loaded before the app's modules can be.

/** Third parties a browser of this app talks to, by who needs them. Mutinynet only. */
export const EXTERNAL_ORIGINS = {
  /** The SDK's default Esplora for the network (`ESPLORA_URL`): on-chain coins and fees. */
  esplora: ["https://mempool.mutinynet.arkade.sh", "wss://mempool.mutinynet.arkade.sh"],
  /** `@arkade-os/swap`'s default registry of Lightning solvers (`REGISTRY_URL`). */
  solverRegistry: ["https://arkade-os.github.io"],
  /** The Nostr relays the mutinynet solvers list in that registry, as of December 2026. */
  solverRelays: ["wss://nostr.arkade.sh"],
} as const;

export type SecurityHeadersInput = {
  operatorUrl: string;
  /** `NEXT_PUBLIC_LIGHTNING_ENABLED`. */
  lightning: boolean;
  /** `NEXT_PUBLIC_LN_REGISTRY_URL`, when it replaces the default registry. */
  registryUrl?: string;
  dev: boolean;
};

type HeaderRule = { source: string; headers: { key: string; value: string }[] };

function serialize(directives: Record<string, readonly string[]>): string {
  return Object.entries(directives)
    .map(([name, sources]) => [name, ...sources].join(" "))
    .join("; ");
}

function contentSecurityPolicies(input: SecurityHeadersInput) {
  const { operatorUrl, lightning, registryUrl, dev } = input;
  const connect = ["'self'", new URL(operatorUrl).origin, ...EXTERNAL_ORIGINS.esplora];
  const registry = registryUrl ? [new URL(registryUrl).origin] : EXTERNAL_ORIGINS.solverRegistry;

  const base = {
    "default-src": ["'self'"],
    // No `onerror=` and the like: React never writes them, injected HTML does.
    "script-src-attr": ["'none'"],
    // Inline styles are everywhere: style props, identicons, diagrams, dialogs.
    "style-src": ["'self'", "'unsafe-inline'"],
    "img-src": ["'self'", "data:", "blob:"],
    "font-src": ["'self'", "data:"],
    "object-src": ["'none'"],
    "base-uri": ["'self'"],
    "form-action": ["'self'"],
    "frame-ancestors": ["'none'"],
  };

  const enforced = serialize({
    ...base,
    // Next writes inline scripts into the prerendered shells. A nonce needs every page rendered per
    // request, which `cacheComponents` (partial prerendering) rules out.
    "script-src": ["'self'", "'unsafe-inline'", ...(dev ? ["'unsafe-eval'"] : [])],
    "connect-src": [
      ...connect,
      // A Lightning address is asked for its invoice at its own domain, whichever it is, and the
      // solvers' relays come from a registry that changes without us.
      ...(lightning ? [...registry, "https:", "wss:"] : []),
      // Hot reload, and a local operator with its explorer.
      ...(dev ? ["ws:", "http://localhost:*"] : []),
    ],
  });

  const wanted = serialize({
    ...base,
    "script-src": ["'self'"],
    "connect-src": [
      ...connect,
      ...(lightning ? [...registry, ...EXTERNAL_ORIGINS.solverRelays] : []),
    ],
  });

  return { enforced, wanted };
}

/** The camera reads the receipt code's QR on the pay page. */
const PERMISSIONS_POLICY = [
  "camera=(self)",
  "microphone=()",
  "geolocation=()",
  "payment=()",
  "usb=()",
  "serial=()",
  "hid=()",
  "bluetooth=()",
  "display-capture=()",
].join(", ");

/** Rules for `headers()` in `next.config.ts`: a later rule overrides an earlier one's key. */
export function securityHeaders(input: SecurityHeadersInput): HeaderRule[] {
  const { enforced, wanted } = contentSecurityPolicies(input);
  const headers = {
    "Content-Security-Policy": enforced,
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY", // browsers without `frame-ancestors`
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Permissions-Policy": PERMISSIONS_POLICY,
    ...(input.dev
      ? {}
      : {
          "Content-Security-Policy-Report-Only": wanted,
          "Strict-Transport-Security": "max-age=63072000",
        }),
  };
  return [
    {
      source: "/:path*",
      headers: Object.entries(headers).map(([key, value]) => ({ key, value })),
    },
    // The address of a pay page is the buyer's payment link.
    { source: "/pay/:path*", headers: [{ key: "Referrer-Policy", value: "no-referrer" }] },
  ];
}
