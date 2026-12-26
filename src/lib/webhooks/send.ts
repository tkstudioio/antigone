import "server-only";

import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import http from "node:http";
import https from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";

// The HTTP client of webhook deliveries (docs/merchant/webhooks.md#where-an-event-is-sent). The URL
// is chosen by a merchant, i.e. by anybody, and requested from inside the gateway's network: only
// public addresses are allowed, checked on the very address the socket connects to.

/** The merchant's URL cannot be used: nothing was sent. The message is safe to show the merchant. */
export class WebhookTargetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WebhookTargetError";
  }
}

const NOT_PUBLIC_V4 = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8], // "this network"
  ["10.0.0.0", 8], // private
  ["100.64.0.0", 10], // carrier-grade NAT (also some clouds' metadata)
  ["127.0.0.0", 8], // loopback
  ["168.63.129.16", 32], // Azure's virtual host
  ["169.254.0.0", 16], // link-local (cloud metadata)
  ["172.16.0.0", 12], // private
  ["192.0.0.0", 24], // protocol assignments
  ["192.0.2.0", 24], // documentation
  ["192.88.99.0", 24], // 6to4 relays
  ["192.168.0.0", 16], // private
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // documentation
  ["203.0.113.0", 24], // documentation
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved, broadcast
] as const) {
  NOT_PUBLIC_V4.addSubnet(net, prefix, "ipv4");
}

// Only 2000::/3 is global unicast: loopback, unique local, link-local, multicast, IPv4-mapped and
// NAT64 addresses are all outside it. Inside it, the ranges that are not hosts or wrap an IPv4 one:
const GLOBAL_V6 = new BlockList();
GLOBAL_V6.addSubnet("2000::", 3, "ipv6");
const NOT_PUBLIC_V6 = new BlockList();
NOT_PUBLIC_V6.addSubnet("2001::", 23, "ipv6"); // protocol assignments, Teredo
NOT_PUBLIC_V6.addSubnet("2001:db8::", 32, "ipv6"); // documentation
NOT_PUBLIC_V6.addSubnet("2002::", 16, "ipv6"); // 6to4
NOT_PUBLIC_V6.addSubnet("3fff::", 20, "ipv6"); // documentation

/** Whether `address` (an IP literal) is a public unicast address; false for anything unreadable. */
export function isPublicAddress(address: string): boolean {
  try {
    const family = isIP(address);
    if (family === 4) return !NOT_PUBLIC_V4.check(address, "ipv4");
    if (family === 6) {
      return GLOBAL_V6.check(address, "ipv6") && !NOT_PUBLIC_V6.check(address, "ipv6");
    }
    return false;
  } catch {
    return false;
  }
}

const isLoopback = (address: string) => address === "::1" || /^127\./.test(address);
const isLocalName = (hostname: string) => hostname === "localhost" || hostname === "127.0.0.1";

/**
 * `https:` with no credentials in the URL; `http:` only to `localhost` / `127.0.0.1`, and never in
 * production (the webhook form accepts it for local development).
 */
export function isDeliverableUrl(value: string, production: boolean): boolean {
  try {
    const url = new URL(value);
    if (url.username || url.password) return false;
    if (url.protocol === "https:") return true;
    return !production && url.protocol === "http:" && isLocalName(url.hostname);
  } catch {
    return false;
  }
}

export type Resolver = (hostname: string) => Promise<LookupAddress[]>;

const systemResolver: Resolver = (hostname) =>
  new Promise((resolve, reject) =>
    dnsLookup(hostname, { all: true, verbatim: true }, (error, addresses) =>
      error ? reject(error) : resolve(addresses)
    )
  );

/**
 * The addresses `url` may be contacted at. Throws {@link WebhookTargetError} when ANY address of the
 * host is not public (a name with one public and one private address is an attack, not a setup).
 * Outside production the local names may resolve to loopback.
 */
export async function resolveTarget(
  url: URL,
  { production, resolve = systemResolver }: { production: boolean; resolve?: Resolver }
): Promise<LookupAddress[]> {
  const hostname = url.hostname.replace(/^\[(.*)\]$/, "$1");
  const literal = isIP(hostname);
  const addresses = literal ? [{ address: hostname, family: literal }] : await resolve(hostname);
  if (addresses.length === 0) throw new WebhookTargetError("Webhook host has no address");
  const local = !production && isLocalName(hostname);
  if (!addresses.every(({ address }) => isPublicAddress(address) || (local && isLoopback(address))))
    throw new WebhookTargetError("Webhook host is not a public address");
  return addresses;
}

/** A `lookup` that answers `addresses` whatever is asked: the socket cannot resolve the name again. */
export function pinnedLookup(addresses: LookupAddress[]): LookupFunction {
  return (_hostname, options, callback) => {
    if (options.all) return callback(null, addresses);
    const { address, family } = addresses[0];
    callback(null, address, family);
  };
}

export type WebhookRequest = {
  url: string;
  headers: Record<string, string>;
  body: string;
  /** For everything: the name resolution, the connection and the answer. */
  timeoutMs: number;
};

/** Sends one webhook and answers its HTTP status; throws when there is none. */
export type WebhookSender = (request: WebhookRequest) => Promise<{ status: number }>;

/**
 * One `POST`. The host is resolved once, checked, and the connection pinned to those addresses, so
 * a name that changes its answer (DNS rebinding) gains nothing; TLS still verifies the certificate
 * for the host name. Redirects are not followed (`node:https` never does). The connection is closed
 * as soon as the status line and headers (at most 16 KiB) are in: the body is never read.
 */
export async function sendWebhook(
  { url: value, headers, body, timeoutMs }: WebhookRequest,
  deps: { resolve?: Resolver; production?: boolean; request?: typeof https.request } = {}
): Promise<{ status: number }> {
  const production = deps.production ?? process.env.NODE_ENV === "production";
  if (!isDeliverableUrl(value, production)) {
    throw new WebhookTargetError("Webhook URL not allowed (use https)");
  }
  const url = new URL(value);
  const signal = AbortSignal.timeout(timeoutMs);
  // `dns.lookup` cannot be cancelled: stop waiting for it at the timeout.
  const timedOut = new Promise<never>((_, reject) =>
    signal.addEventListener("abort", () => reject(signal.reason), { once: true })
  );
  timedOut.catch(() => {});
  const addresses = await Promise.race([
    resolveTarget(url, { production, resolve: deps.resolve }),
    timedOut,
  ]);

  const request = deps.request ?? (url.protocol === "http:" ? http.request : https.request);
  return new Promise((resolve, reject) => {
    const req = request(
      url,
      {
        method: "POST",
        headers: { ...headers, "content-length": String(Buffer.byteLength(body)) },
        lookup: pinnedLookup(addresses),
        agent: false, // no pooled connection from an earlier resolution
        maxHeaderSize: 16 * 1024,
        signal,
      },
      (response) => {
        const status = response.statusCode ?? 0;
        response.on("error", () => {});
        response.destroy();
        resolve({ status });
      }
    );
    req.on("error", reject);
    req.end(body);
  });
}
