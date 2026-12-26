// Which client a request comes from, for rate limiting (docs/ddos.md). Only headers the hosting
// platform writes itself may name it: a header the client can set would let it pick its own bucket.

/** Longest value kept: a full IPv6 address is 45 characters. */
const MAX_LENGTH = 64;

const first = (value: string | null) => value?.split(",")[0]?.trim() ?? "";
const last = (value: string | null) => value?.split(",").at(-1)?.trim() ?? "";

/**
 * The /64 of an IPv6 address (the block one subscriber gets, so it could otherwise rotate through
 * billions of buckets); IPv4 and IPv4-mapped addresses as they are.
 */
export function ipBucket(address: string): string {
  const value = address.trim().toLowerCase().slice(0, MAX_LENGTH);
  if (!value.includes(":")) return value;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(value);
  if (mapped) return mapped[1];
  const [head, tail] = value.split("%")[0].split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const zeros = tail === undefined ? 0 : Math.max(0, 8 - left.length - right.length);
  const groups = [...left, ...Array<string>(zeros).fill("0"), ...right];
  return `${groups
    .slice(0, 4)
    .map((group) => group.replace(/^0+(?=.)/, ""))
    .join(":")}::/64`;
}

/**
 * The client IP (IPv6: its /64) as the hosting platform reports it, or "" when no proxy says
 * (local development). Callers that rate-limit by IP must fall back to another key, or skip the
 * limit, on "": a shared "unknown" bucket would let a handful of requests lock every client out.
 *
 * On Vercel (`VERCEL` is set) `x-vercel-forwarded-for` is the platform's own header, which a proxy
 * in front cannot overwrite; `x-real-ip` is its twin. Elsewhere the proxy must set `x-real-ip` or
 * append to `x-forwarded-for`, whose LAST hop is then the one it saw (the first is whatever the
 * client sent).
 */
export function clientIp(request: Request): string {
  const { headers } = request;
  const platform = process.env.VERCEL ? first(headers.get("x-vercel-forwarded-for")) : "";
  const address =
    platform || first(headers.get("x-real-ip")) || last(headers.get("x-forwarded-for"));
  return address ? ipBucket(address) : "";
}
