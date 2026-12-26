import "server-only";

import { schnorr } from "@noble/curves/secp256k1.js";
import { hex } from "@scure/base";
import type { Session } from "next-auth";
import type { NextRequest } from "next/server";
import type { z } from "zod";
import { db } from "@/db";
import { hasSealedBuyer } from "@/lib/crypto/payment-seal";
import { currentAudience } from "@/lib/auth/audience";
import { clientIp, consumeRateLimit } from "@/lib/auth/rate-limit";
import { requireAdminRoute, requireSessionRoute } from "@/lib/auth/session";
import {
  AUDIENCE_HEADER,
  bodySha256Hex,
  canonicalSignedMessage,
  NONCE_HEADER,
  NONCE_PATTERN,
  SIGNATURE_HEADER,
  SIGNED_REQUEST_CLOCK_SKEW_MS,
  SIGNED_REQUEST_TTL_MS,
  TIMESTAMP_HEADER,
} from "@/lib/auth/signed-envelope";
import { GatewayNotConfiguredError } from "@/lib/app-url";
import { ARBITER_NOT_MERCHANT, isArbiterKey } from "@/lib/backend/admin-key";
import { chatPartyKeys } from "@/lib/backend/query-chat";
import { toXOnly } from "@/lib/utils";
import { pubkeySchema } from "@/validators";

/**
 * The single server-side entry point for signed mutations. A route exports
 * `signedRoute({ ... })` instead of a bare handler; there is no other way to verify a signature.
 *
 * Pipeline: auth gating -> audience -> per-IP rate limit -> read raw body (size and time capped) ->
 * signer -> freshness
 * -> rebuild the v3 envelope for THIS gateway's audience and Schnorr verify against the signer pubkey
 * -> validate the payload with the Zod schema -> persist a `SignedAction` row (the unique nonce is the
 * anti-replay store; with `evidence: false` a short-lived `SignedNonce`) -> call the handler.
 *
 * Signer:
 *  - `session`      the logged-in merchant's pubkey (never the arbiter's key: 403);
 *  - `admin`        the logged-in admin's pubkey (non-admin sessions get 403 before verification);
 *  - `body-pubkey`  the `pubkey` field inside the JSON body (pre-session routes, i.e. register).
 *  - `payment-buyer` the buyer key of the payment named by the route's `id` (`Payment.buyerPubkey`):
 *                   404 for an unknown payment, 409 when no buyer registered yet (JSON mode only).
 *  - `chat-party`   the `pubkey` field inside the JSON body, which must be the payment's merchant,
 *                   buyer or the arbiter (`ADMIN_PUBKEY`) of the route's `id`: 404 for an unknown
 *                   payment, 403 for any other key, then the signature must verify (401).
 *  - `merchant`     a merchant, with or without a browser session: the session's pubkey when the
 *                   request carries no `x-request-pubkey` header (the dashboard, same as `session`);
 *                   otherwise the header's key, which must be a registered merchant (403), with a
 *                   pre-storage rate limit (`MERCHANT_KEY_RATE_LIMIT`). The mobile POS signs with
 *                   the account key the same mnemonic derives, and holds no session cookie. The
 *                   arbiter's key is refused on both paths (403), in either parity.
 *                   A route with `createsMerchant` (the first settings `PUT`) also accepts a header
 *                   key that has no `Merchant` row yet, if it belongs to a registered `Account`:
 *                   the handler's upsert creates the row.
 */

export type SignedSigner =
  "session" | "admin" | "body-pubkey" | "payment-buyer" | "chat-party" | "merchant";

/** Header naming the signer's key for `merchant` requests made without a session (the app). */
export const SIGNER_PUBKEY_HEADER = "x-request-pubkey";

/** Budget of `merchant` requests signed by a header key (no session), per client IP or key. */
export const MERCHANT_KEY_RATE_LIMIT: SignedRateLimit = {
  name: "merchant-key",
  limit: 60,
  windowMs: 60_000,
};

/** Signers without a session: anyone may call, so a pre-storage rate limit applies by default. */
type PublicSigner = "body-pubkey" | "payment-buyer" | "chat-party";
const isPublicSigner = (signer: SignedSigner) =>
  signer === "body-pubkey" || signer === "payment-buyer" || signer === "chat-party";

/** The persisted evidence row of the request being handled. */
export type VerifiedAction = {
  id: number;
  pubkey: string;
  signature: string;
  nonce: string;
  ts: number;
  bodySha256: string;
};

/**
 * A per-client-IP request budget checked BEFORE the signature is verified or anything is stored.
 * Public `body-pubkey` routes need it: anyone can mint a fresh key and sign, so a valid signature
 * alone does not stop a flood of `SignedAction` rows. `name` selects the bucket.
 */
export type SignedRateLimit = { name: string; limit: number; windowMs: number };

/** The bucket every `body-pubkey` route gets unless it names its own. */
export const DEFAULT_PUBLIC_RATE_LIMIT: SignedRateLimit = {
  name: "public",
  limit: 20,
  windowMs: 60_000,
};

type SessionFor<TSigner extends SignedSigner> = TSigner extends PublicSigner
  ? null
  : TSigner extends "merchant"
    ? Session | null
    : Session;

/** Dynamic route segments (always strings), e.g. `{ id: "12" }`. */
type RouteParams = Record<string, string>;

type RouteContext = { params: Promise<RouteParams> };

export type SignedJsonContext<
  TSchema extends z.ZodType,
  TSigner extends SignedSigner,
  TEvidence extends boolean = true,
> = {
  req: NextRequest;
  params: RouteParams;
  session: SessionFor<TSigner>;
  pubkey: string;
  payload: z.output<TSchema>;
  /** The stored evidence row; null on a route with `evidence: false`, which keeps none. */
  action: TEvidence extends false ? null : VerifiedAction;
};

export type SignedRawContext<TSigner extends Exclude<SignedSigner, PublicSigner>> = {
  req: NextRequest;
  params: RouteParams;
  session: SessionFor<TSigner>;
  pubkey: string;
  bytes: Uint8Array;
  contentType: string;
  action: VerifiedAction;
};

type JsonOptions<
  TSchema extends z.ZodType,
  TSigner extends SignedSigner,
  TEvidence extends boolean,
> = {
  body?: "json";
  schema: TSchema;
  signer: TSigner;
  /**
   * Persist the raw JSON body text in `signed_action.body` (default true). Set to false for bodies
   * that carry secrets in plaintext; only the hash is stored then.
   */
  storeBody?: boolean;
  /**
   * Keep the request as a `SignedAction` (default true). Set to false on routes that only READ: the
   * signature proves who asks, but nobody ever needs it again, so only the nonce is kept, in
   * `signed_nonce`, until the request is too old to be accepted anyway (`NONCE_RETENTION_MS`). A
   * replay is still a 409. The handler gets `action: null`. Never use it on a route that writes.
   */
  evidence?: TEvidence;
  /** Body size cap (default `DEFAULT_JSON_MAX_BYTES`), same checks as raw mode; 413 beyond it. */
  maxBytes?: number;
  /**
   * Pre-storage rate limit, 429 beyond it. Defaults to `DEFAULT_PUBLIC_RATE_LIMIT` for
   * `body-pubkey` routes and to none for session/admin routes (they already need a session).
   */
  rateLimit?: SignedRateLimit;
  /**
   * Only with signer `merchant`: the route is how a merchant comes to exist (first settings save),
   * so a header-signed key with no `Merchant` row yet is let through when it is a registered
   * `Account`. Every other `merchant` route refuses such a key (403).
   */
  createsMerchant?: boolean;
  handler: (ctx: SignedJsonContext<TSchema, TSigner, TEvidence>) => Promise<Response> | Response;
};

/** Default cap for signed JSON bodies: far above any settings/key body, far below abuse. */
export const DEFAULT_JSON_MAX_BYTES = 32 * 1024;

type RawOptions<TSigner extends Exclude<SignedSigner, PublicSigner>> = {
  body: "raw";
  signer: TSigner;
  /** Hard cap on the body size, checked on `Content-Length` and on the bytes actually read. */
  maxBytes: number;
  /** Error message returned with 413 when `maxBytes` is exceeded. */
  maxBytesMessage?: string;
  handler: (ctx: SignedRawContext<TSigner>) => Promise<Response> | Response;
};

/**
 * How long the nonce of an `evidence: false` request is kept after its timestamp: the time the
 * request stays fresh plus a margin for clocks that differ between instances. After it the request
 * is refused as stale, so forgetting its nonce cannot allow a replay.
 */
export const NONCE_RETENTION_MS = SIGNED_REQUEST_TTL_MS + 5 * 60_000;

/** Expired nonces removed by each insert: more than it adds, so the table stays bounded. */
export const NONCE_PRUNE_BATCH = 50;

/** Store a read's nonce and drop some expired ones. Throws the unique violation of a replay. */
async function storeNonce(nonce: string, ts: number): Promise<void> {
  await db.signedNonce.create({
    data: { nonce, expiresAt: new Date(ts + NONCE_RETENTION_MS) },
    select: { nonce: true },
  });
  try {
    await db.signedNonce.deleteMany({
      where: { expiresAt: { lt: new Date() } },
      limit: NONCE_PRUNE_BATCH,
    });
  } catch (error) {
    // Housekeeping only: the next read prunes again.
    console.error("[signed-route] pruning expired nonces failed", error);
  }
}

/** How long a client may take to send the whole body (408 beyond it). */
export const BODY_READ_TIMEOUT_MS = 10_000;

/**
 * Spend one request of `limit` for `client` (`ip:…`, or a fallback key); false when the budget is
 * gone. The only place in this file that touches the rate limiter.
 */
async function withinLimit(limit: SignedRateLimit, client: string): Promise<boolean> {
  return consumeRateLimit(`signed:${limit.name}:${client}`, limit.limit, limit.windowMs);
}

/**
 * The request body, `"too-large"` as soon as it exceeds `maxBytes` (a chunked body declares no
 * length, so the cap is enforced while reading and the rest is never buffered), or `"timeout"` when
 * it is not complete within `BODY_READ_TIMEOUT_MS`.
 */
async function readBody(
  req: NextRequest,
  maxBytes: number
): Promise<Uint8Array | "too-large" | "timeout"> {
  if (!req.body) return new Uint8Array();
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), BODY_READ_TIMEOUT_MS);
  });
  try {
    for (;;) {
      const next = await Promise.race([reader.read(), deadline]);
      if (next !== "timeout" && next.done) break;
      if (next !== "timeout") size += next.value.byteLength;
      if (next === "timeout" || size > maxBytes) {
        void reader.cancel().catch(() => {});
        return next === "timeout" ? "timeout" : "too-large";
      }
      chunks.push(next.value);
    }
  } finally {
    clearTimeout(timer);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

function fail(status: number, error: string): Response {
  return Response.json({ error }, { status });
}

function isUniqueViolation(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: unknown }).code === "P2002";
}

type Verified = {
  session: Session | null;
  pubkey: string;
  bytes: Uint8Array;
  /** Null with `evidence: false`. */
  action: VerifiedAction | null;
  /** The body parsed by the route's schema (json mode only). */
  payload?: unknown;
};

async function verifySignedRequest(
  req: NextRequest,
  opts: {
    signer: SignedSigner;
    mode: "json" | "raw";
    storeBody: boolean;
    /** Json mode: the body must parse with it before anything is stored. */
    schema?: z.ZodType;
    evidence: boolean;
    maxBytes: number;
    maxBytesMessage?: string;
    rateLimit?: SignedRateLimit;
    createsMerchant?: boolean;
    /** The route's dynamic segments (`payment-buyer` reads `id`). */
    params: RouteParams;
  }
): Promise<{ ok: true; value: Verified } | { ok: false; response: Response }> {
  const { signer, mode } = opts;

  // 1. Auth gating (before any verification work).
  let session: Session | null = null;
  // `merchant` without a session: the key named by the header signs (resolved in step 5).
  const merchantKey = signer === "merchant" ? req.headers.get(SIGNER_PUBKEY_HEADER) : null;
  if (signer === "session" || (signer === "merchant" && merchantKey === null)) {
    const auth = await requireSessionRoute();
    if (!auth.ok) return { ok: false, response: auth.response };
    session = auth.session;
  } else if (signer === "admin") {
    const auth = await requireAdminRoute();
    if (!auth.ok) return { ok: false, response: auth.response };
    session = auth.session;
  }

  // 2. Signature metadata headers.
  const signature = req.headers.get(SIGNATURE_HEADER);
  const tsHeader = req.headers.get(TIMESTAMP_HEADER);
  const nonce = req.headers.get(NONCE_HEADER);
  if (!signature || !tsHeader || !nonce) {
    return { ok: false, response: fail(401, "Missing signature") };
  }
  // The nonce becomes a unique DB key: only a short, plain token is accepted.
  if (!NONCE_PATTERN.test(nonce)) {
    return { ok: false, response: fail(401, "Invalid request nonce") };
  }
  const ts = Number(tsHeader);
  if (!Number.isSafeInteger(ts)) {
    return { ok: false, response: fail(401, "Request timestamp out of range") };
  }

  // 2b. Audience. The header is only the client's claim, used for a readable error: the signature is
  // verified against this gateway's own origin below, never against the header.
  let audience: string;
  try {
    audience = currentAudience();
  } catch (error) {
    if (!(error instanceof GatewayNotConfiguredError)) throw error;
    console.error("[signed-route]", error.message);
    return { ok: false, response: fail(503, "The gateway cannot take signed requests right now") };
  }
  const claimedAudience = req.headers.get(AUDIENCE_HEADER);
  if (!claimedAudience) {
    return {
      ok: false,
      response: fail(401, "Missing request audience: reload the page or update the app"),
    };
  }
  if (claimedAudience !== audience) {
    return {
      ok: false,
      response: fail(401, `This request was signed for another address. Use ${audience}`),
    };
  }

  // 2c. Rate limit, before the body is read when the client IP is known (always, behind the hosting
  // proxy). Without a proxy IP header (local development) the bucket falls back to the signer pubkey
  // or the payment id, known only in step 5.
  const limit =
    opts.rateLimit ??
    (merchantKey !== null
      ? MERCHANT_KEY_RATE_LIMIT
      : isPublicSigner(signer)
        ? DEFAULT_PUBLIC_RATE_LIMIT
        : null);
  const ip = clientIp(req);
  const tooMany = () => ({
    ok: false as const,
    response: fail(429, "Too many requests. Try again shortly."),
  });
  if (limit && ip && !(await withinLimit(limit, `ip:${ip}`))) return tooMany();
  const overLimit = async (fallback: string) =>
    limit !== null && !ip && !(await withinLimit(limit, fallback));

  // 3. Raw body, size-capped in both modes (declared length first, then the bytes actually read).
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > opts.maxBytes) {
    return { ok: false, response: fail(413, opts.maxBytesMessage ?? "Request body too large") };
  }
  const bytes = await readBody(req, opts.maxBytes);
  if (bytes === "timeout") {
    return { ok: false, response: fail(408, "The request body took too long to arrive") };
  }
  if (bytes === "too-large") {
    return { ok: false, response: fail(413, opts.maxBytesMessage ?? "Request body too large") };
  }

  // 4. Parse JSON (json mode); needed up front to resolve a body-pubkey signer.
  let json: unknown;
  let bodyText: string | null = null;
  if (mode === "json") {
    try {
      // Strict: the stored text must hash to the signed bytes. A lenient decoder would drop a BOM or
      // replace invalid bytes, and the evidence would later read as altered by the server.
      bodyText = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
      json = JSON.parse(bodyText);
    } catch {
      return { ok: false, response: fail(400, "Invalid JSON body") };
    }
  }

  // 5. Resolve the signer pubkey (and the rate limit of a client without a known IP, before any query).
  let pubkey: string;
  if (signer === "body-pubkey") {
    const candidate = pubkeySchema.safeParse((json as { pubkey?: unknown } | null)?.pubkey);
    if (!candidate.success) {
      return { ok: false, response: fail(400, "Invalid request body") };
    }
    pubkey = candidate.data;
    if (await overLimit(`pk:${pubkey}`)) return tooMany();
  } else if (signer === "payment-buyer") {
    const id = opts.params.id ?? "";
    if (await overLimit(`payment:${id}`)) return tooMany();
    const payment = id
      ? await db.payment.findUnique({
          where: { id },
          select: { id: true, buyerPubkey: true, buyerMac: true },
        })
      : null;
    if (!payment) return { ok: false, response: fail(404, "Payment not found") };
    if (!payment.buyerPubkey) {
      return { ok: false, response: fail(409, "No buyer has registered for this payment") };
    }
    // The key that registered, not one written into the row since.
    if (!hasSealedBuyer(payment)) {
      console.error("[signed-route] the stored buyer is not the one that registered", id);
      return { ok: false, response: fail(409, "This payment's record was changed") };
    }
    pubkey = payment.buyerPubkey;
  } else if (signer === "chat-party") {
    const candidate = pubkeySchema.safeParse((json as { pubkey?: unknown } | null)?.pubkey);
    if (!candidate.success) {
      return { ok: false, response: fail(400, "Invalid request body") };
    }
    const id = opts.params.id ?? "";
    if (await overLimit(`payment:${id}`)) return tooMany();
    const parties = id ? await chatPartyKeys(id) : null;
    if (!parties) return { ok: false, response: fail(404, "Payment not found") };
    if (!parties.includes(candidate.data)) {
      return { ok: false, response: fail(403, "Not a party of this payment") };
    }
    pubkey = candidate.data;
  } else if (merchantKey !== null) {
    const candidate = pubkeySchema.safeParse(merchantKey);
    if (!candidate.success) {
      return { ok: false, response: fail(400, "Invalid signer pubkey") };
    }
    if (await overLimit(`pk:${candidate.data}`)) return tooMany();
    // The arbiter decides disputes, so it must never be a party of a payment.
    if (isArbiterKey(candidate.data)) {
      return { ok: false, response: fail(403, ARBITER_NOT_MERCHANT) };
    }
    const merchant = await db.merchant.findUnique({
      where: { pubkey: candidate.data },
      select: { pubkey: true },
    });
    if (!merchant) {
      if (!opts.createsMerchant) {
        return {
          ok: false,
          response: fail(403, "Not a merchant: save your business name and payout address first"),
        };
      }
      // The first settings save creates the merchant: the key must be a registered account.
      const account = await db.account.findUnique({
        where: { pubkey: candidate.data },
        select: { pubkey: true },
      });
      if (!account) return { ok: false, response: fail(403, "Register this account first") };
    }
    pubkey = candidate.data;
  } else {
    pubkey = session!.user.pubkey;
    // `session` and `merchant` routes are the merchant's: the arbiter's key is refused here too.
    if (signer !== "admin" && isArbiterKey(pubkey)) {
      return { ok: false, response: fail(403, ARBITER_NOT_MERCHANT) };
    }
    if (await overLimit(`pk:${pubkey}`)) return tooMany();
  }

  // 6. Freshness: stale requests and requests future-dated beyond a small clock skew are rejected,
  // so a signature is only ever "fresh" within roughly [ts - skew, ts + TTL].
  const age = Date.now() - ts;
  if (age > SIGNED_REQUEST_TTL_MS || age < -SIGNED_REQUEST_CLOCK_SKEW_MS) {
    return { ok: false, response: fail(401, "Request timestamp out of range") };
  }

  // 7. Rebuild the envelope from the request itself and verify the Schnorr signature.
  const url = new URL(req.url);
  const bodySha256 = bodySha256Hex(bytes);
  const message = new TextEncoder().encode(
    canonicalSignedMessage({
      audience,
      method: req.method.toUpperCase(),
      path: `${url.pathname}${url.search}`,
      ts,
      nonce,
      bodySha256,
    })
  );
  let valid = false;
  try {
    valid = schnorr.verify(hex.decode(signature), message, toXOnly(hex.decode(pubkey)));
  } catch {
    valid = false;
  }
  if (!valid) return { ok: false, response: fail(401, "Invalid signature") };

  // 8. Validate the payload before storing: a body the route refuses never becomes a row. Its nonce
  // is not consumed, which is harmless: the same request can only be refused again.
  let payload: unknown;
  if (opts.schema) {
    const parsed = opts.schema.safeParse(json);
    if (!parsed.success) {
      return {
        ok: false,
        response: fail(422, parsed.error.issues[0]?.message ?? "Invalid request body"),
      };
    }
    payload = parsed.data;
  }

  // 9. Persist the evidence. The unique nonce is the anti-replay store: it is inserted only after a
  // valid signature (an attacker cannot grief by pre-consuming nonces) and kept forever, or, for a
  // read (`evidence: false`), for as long as the request could still be fresh.
  let action: VerifiedAction | null = null;
  try {
    if (!opts.evidence) {
      await storeNonce(nonce, ts);
      return { ok: true, value: { session, pubkey, bytes, action, payload } };
    }
    const row = await db.signedAction.create({
      data: {
        pubkey,
        audience,
        method: req.method.toUpperCase(),
        path: `${url.pathname}${url.search}`,
        ts: BigInt(ts),
        nonce,
        bodySha256,
        body: mode === "json" && opts.storeBody ? bodyText : null,
        signature,
      },
      select: { id: true },
    });
    action = { id: row.id, pubkey, signature, nonce, ts, bodySha256 };
  } catch (err) {
    if (isUniqueViolation(err)) return { ok: false, response: fail(409, "Replay detected") };
    throw err;
  }

  return { ok: true, value: { session, pubkey, bytes, action, payload } };
}

export function signedRoute<
  TSchema extends z.ZodType,
  TSigner extends SignedSigner,
  TEvidence extends boolean = true,
>(
  options: JsonOptions<TSchema, TSigner, TEvidence>
): (req: NextRequest, ctx: RouteContext) => Promise<Response>;
export function signedRoute<TSigner extends Exclude<SignedSigner, PublicSigner>>(
  options: RawOptions<TSigner>
): (req: NextRequest, ctx: RouteContext) => Promise<Response>;
export function signedRoute(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  options: JsonOptions<z.ZodType, SignedSigner, any> | RawOptions<any>
): (req: NextRequest, ctx: RouteContext) => Promise<Response> {
  return async (req, ctx) => {
    const params = ctx?.params ? await ctx.params : {};

    if (options.body === "raw") {
      const result = await verifySignedRequest(req, {
        signer: options.signer,
        mode: "raw",
        storeBody: false,
        evidence: true,
        maxBytes: options.maxBytes,
        maxBytesMessage: options.maxBytesMessage,
        params,
      });
      if (!result.ok) return result.response;
      const { session, pubkey, bytes, action } = result.value;
      return options.handler({
        req,
        params,
        session,
        pubkey,
        bytes,
        contentType: req.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "",
        action: action!,
      });
    }

    const result = await verifySignedRequest(req, {
      signer: options.signer,
      mode: "json",
      storeBody: options.storeBody ?? true,
      schema: options.schema,
      evidence: options.evidence ?? true,
      maxBytes: options.maxBytes ?? DEFAULT_JSON_MAX_BYTES,
      rateLimit: options.rateLimit,
      createsMerchant: options.createsMerchant,
      params,
    });
    if (!result.ok) return result.response;
    const { session, pubkey, action, payload } = result.value;

    return options.handler({
      req,
      params,
      session,
      pubkey,
      payload,
      action,
    });
  };
}
