import "server-only";

import type { Prisma } from "@prisma/client";
import { db } from "@/db";
import { decryptString, webhookSecretContext } from "@/lib/crypto/symmetric";
import { SIGNATURE_HEADER, signWebhook } from "./sign";

// Webhook delivery from the outbox (docs/merchant/webhooks.md), run by the tick after the sync.
// At-least-once: the same event (same `id`, same body) until a 2xx or the last attempt.

const MINUTE = 60_000;
/**
 * The minimum wait after each failed attempt. Attempts run from the tick (every 15 minutes), so
 * each one goes out at the first tick after its due time: attempt 1 at the tick that wrote the
 * event (or the next one), the 1-minute retry in practice about 15 minutes later.
 */
export const RETRY_DELAYS_MS = [MINUTE, 5 * MINUTE, 30 * MINUTE, 120 * MINUTE, 720 * MINUTE];
/** 1 + 5 retries. */
export const MAX_ATTEMPTS = RETRY_DELAYS_MS.length + 1;
export const DELIVERY_TIMEOUT_MS = 10_000;
/**
 * How long a claimed attempt stays out of other runs' reach (well above the timeout). A run that
 * dies mid-attempt leaves the event due again after this, as the next attempt (the interrupted one
 * counts and has no delivery row); the merchant may then see the event twice (same id).
 */
export const CLAIM_LEASE_MS = 2 * MINUTE;
/** Events attempted per run, all in parallel: the tick must fit in its 60 s. */
export const DELIVERY_BATCH = 25;
const ERROR_MAX = 200;

export type DeliveryReport = {
  /** Attempts sent. */
  attempted: number;
  delivered: number;
  /** Failed attempts with another one scheduled. */
  retrying: number;
  /** Failed last attempts: the event is `failed`. */
  failed: number;
  /** Events found without a webhook URL: marked `no_endpoint`, not sent. */
  noEndpoint: number;
};

/**
 * `https:` always; `http:` only to `localhost` / `127.0.0.1`, and never in production (the webhook
 * form accepts it for local development).
 */
export function isDeliverableUrl(value: string, production: boolean): boolean {
  try {
    const url = new URL(value);
    if (url.protocol === "https:") return true;
    return (
      !production &&
      url.protocol === "http:" &&
      (url.hostname === "localhost" || url.hostname === "127.0.0.1")
    );
  } catch {
    return false;
  }
}

type Outcome =
  | { kind: "sent"; status: "delivered" | "retrying" | "failed" }
  | { kind: "no_endpoint" }
  /** The last attempt was interrupted: the event is marked `failed` without another send. */
  | { kind: "abandoned" }
  | { kind: "skipped" };

/**
 * Sends every due webhook event (oldest first, at most {@link DELIVERY_BATCH}). Each attempt is
 * claimed first by a compare-and-set on the `nextAttemptAt` this run read, so overlapping runs
 * never send the same attempt twice. A 2xx marks the event `delivered`; anything else (another
 * status, a redirect — never followed —, a timeout, a network error) records the attempt and
 * schedules the next after {@link RETRY_DELAYS_MS}, or marks the event `failed` after the last.
 */
export async function deliverDue(
  now: Date = new Date(),
  options: { fetch?: typeof fetch } = {}
): Promise<DeliveryReport> {
  const send = options.fetch ?? globalThis.fetch;
  const due = await db.webhookEvent.findMany({
    where: { status: "pending", nextAttemptAt: { lte: now } },
    orderBy: { nextAttemptAt: "asc" },
    take: DELIVERY_BATCH,
    select: { id: true, nextAttemptAt: true, attempts: true },
  });
  const report: DeliveryReport = {
    attempted: 0,
    delivered: 0,
    retrying: 0,
    failed: 0,
    noEndpoint: 0,
  };
  const outcomes = await Promise.all(
    due.map(async (event) => {
      try {
        return await deliverOne(event, now, send);
      } catch (error) {
        // A database error: the claim (if taken) lapses and the attempt is due again.
        console.error("[webhooks] delivery error", event.id, error);
        return { kind: "skipped" } as const;
      }
    })
  );
  for (const outcome of outcomes) {
    if (outcome.kind === "no_endpoint") report.noEndpoint++;
    if (outcome.kind === "abandoned") report.failed++;
    if (outcome.kind !== "sent") continue;
    report.attempted++;
    report[outcome.status]++;
  }
  return report;
}

type DueEvent = { id: string; nextAttemptAt: Date | null; attempts: number };

/**
 * Claims the next attempt of a due event: one compare-and-set on the `nextAttemptAt` and
 * `attempts` this run read moves `nextAttemptAt` to `now + CLAIM_LEASE_MS` and counts the attempt.
 * Claims are serialized by it, so every claimed attempt has its own number (unique per event in
 * `webhook_delivery`), and an attempt interrupted by a crash still counts. Null when another run
 * claimed first.
 */
export async function claimAttempt(
  event: DueEvent,
  now: Date
): Promise<{ attempt: number; lease: Date } | null> {
  const lease = new Date(now.getTime() + CLAIM_LEASE_MS);
  const attempt = event.attempts + 1;
  const { count } = await db.webhookEvent.updateMany({
    where: {
      id: event.id,
      status: "pending",
      nextAttemptAt: event.nextAttemptAt,
      attempts: event.attempts,
    },
    data: { nextAttemptAt: lease, attempts: attempt },
  });
  return count === 1 ? { attempt, lease } : null;
}

const isUniqueViolation = (error: unknown) =>
  typeof error === "object" && error !== null && (error as { code?: unknown }).code === "P2002";

async function deliverOne(event: DueEvent, now: Date, send: typeof fetch): Promise<Outcome> {
  if (event.attempts >= MAX_ATTEMPTS) {
    // The last attempt was claimed and interrupted (its claim lapsed): nothing is left to try.
    const { count } = await db.webhookEvent.updateMany({
      where: { id: event.id, status: "pending", nextAttemptAt: event.nextAttemptAt },
      data: { status: "failed", nextAttemptAt: null },
    });
    return count === 1 ? { kind: "abandoned" } : { kind: "skipped" };
  }
  const claim = await claimAttempt(event, now);
  if (!claim) return { kind: "skipped" };
  const { attempt, lease } = claim;

  const row = await db.webhookEvent.findUniqueOrThrow({
    where: { id: event.id },
    select: {
      payload: true,
      payment: {
        select: {
          merchant: { select: { pubkey: true, webhookUrl: true, webhookSecretEnc: true } },
        },
      },
    },
  });
  const { pubkey, webhookUrl, webhookSecretEnc } = row.payment.merchant;
  if (!webhookUrl || !webhookSecretEnc) {
    // Nothing was sent: the claimed attempt is not counted.
    await db.webhookEvent.updateMany({
      where: { id: event.id, nextAttemptAt: lease },
      data: { status: "no_endpoint", nextAttemptAt: null, attempts: event.attempts },
    });
    return { kind: "no_endpoint" };
  }

  const result = await post(webhookUrl, pubkey, webhookSecretEnc, row.payload, now, send);
  const last = attempt >= MAX_ATTEMPTS;
  const next = result.ok || last ? null : new Date(now.getTime() + RETRY_DELAYS_MS[attempt - 1]);
  const status = result.ok ? "delivered" : last ? "failed" : "retrying";
  if (!result.ok) {
    // Never the URL (it may carry a token), the body or the secret.
    console.warn("[webhooks] attempt failed", event.id, attempt, result.httpStatus ?? result.error);
  }
  // Still ours only while the lease is: a run that took over after it lapsed owns the event.
  const update = () =>
    db.webhookEvent.updateMany({
      where: { id: event.id, nextAttemptAt: lease },
      data: { status: result.ok ? "delivered" : last ? "failed" : "pending", nextAttemptAt: next },
    });
  const delivery: Prisma.WebhookDeliveryUncheckedCreateInput = {
    eventId: event.id,
    attempt,
    status,
    httpStatus: result.httpStatus,
    error: result.error,
    nextAttemptAt: next,
    createdAt: now,
  };
  try {
    await db.$transaction([db.webhookDelivery.create({ data: delivery }), update()]);
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    // (eventId, attempt) is unique and claims number attempts one by one, so this cannot happen
    // short of a bug; the event's state still moves on so it is never stuck.
    console.warn("[webhooks] attempt already recorded", event.id, attempt);
    await update();
  }
  return { kind: "sent", status };
}

/** One signed POST. Never follows a redirect; never reads the response body. */
async function post(
  url: string,
  pubkey: string,
  secretEnc: string,
  body: string,
  now: Date,
  send: typeof fetch
): Promise<{ ok: boolean; httpStatus: number | null; error: string | null }> {
  if (!isDeliverableUrl(url, process.env.NODE_ENV === "production")) {
    return { ok: false, httpStatus: null, error: "Webhook URL not allowed (use https)" };
  }
  let secret: string;
  try {
    secret = decryptString(secretEnc, webhookSecretContext(pubkey));
  } catch {
    return { ok: false, httpStatus: null, error: "Webhook secret unavailable" };
  }
  try {
    const response = await send(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "user-agent": "AntigonePay-Webhooks/1",
        [SIGNATURE_HEADER]: signWebhook(secret, body, Math.floor(now.getTime() / 1000)),
      },
      body,
      redirect: "manual",
      signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS),
    });
    await response.body?.cancel().catch(() => {});
    const ok = response.status >= 200 && response.status < 300;
    const redirect = response.status >= 300 && response.status < 400;
    return {
      ok,
      httpStatus: response.status,
      error: redirect ? "Redirect not followed" : null,
    };
  } catch (error) {
    const name = error instanceof Error || error instanceof DOMException ? error.name : "";
    if (name === "TimeoutError" || name === "AbortError") {
      return {
        ok: false,
        httpStatus: null,
        error: `Timed out after ${DELIVERY_TIMEOUT_MS / 1000} s`,
      };
    }
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, httpStatus: null, error: `Request failed: ${message}`.slice(0, ERROR_MAX) };
  }
}
