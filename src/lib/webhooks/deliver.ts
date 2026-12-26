import "server-only";

import { Prisma } from "@prisma/client";
import { db } from "@/db";
import { SIGNED_ACTION_SELECT, toSignedActionRecord } from "@/lib/backend/signed-action-record";
import { decryptString, webhookSecretContext } from "@/lib/crypto/symmetric";
import { verifyMerchantWebhook } from "@/lib/merchant/settings";
import { sendWebhook, WebhookTargetError, type WebhookSender } from "./send";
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
/** Events attempted per batch, all in parallel: the tick must fit in its 60 s. */
export const DELIVERY_BATCH = 25;
/** Of those, at most this many for one merchant: also the most requests its endpoint gets at once. */
export const MERCHANT_BATCH = 5;
/** Attempts per run for one merchant; the rest of its events wait for the next run. */
export const MERCHANT_RUN = 200;
/**
 * After this many rounds in a row in which every attempt failed, an endpoint is paused, longer each
 * time. Always shorter than the retry wait an event has reached by then (30 min after its third
 * attempt), so the pause delays the backlog of a dead endpoint, never the retries of a lone event.
 */
export const PAUSE_AFTER_ROUNDS = 3;
const FIRST_PAUSE_MS = 15 * MINUTE;
const MAX_PAUSE_MS = 120 * MINUTE;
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

type Outcome =
  | { kind: "sent"; status: "delivered" | "retrying" | "failed" }
  | { kind: "no_endpoint" }
  /** The last attempt was interrupted: the event is marked `failed` without another send. */
  | { kind: "abandoned" }
  | { kind: "skipped" };

/** What one tick keeps between its batches, so the caps hold for the whole run. */
export type DeliveryRun = {
  /** Attempts sent so far, per merchant. */
  sent: Map<string, number>;
  /** Merchants whose endpoint failed a whole round: left alone until the next run. */
  failing: Set<string>;
};

export const newDeliveryRun = (): DeliveryRun => ({ sent: new Map(), failing: new Set() });

type DueEvent = {
  id: string;
  nextAttemptAt: Date | null;
  attempts: number;
};
type DueRow = DueEvent & { merchantPubkey: string; webhookFailures: number };

/**
 * The next batch, shared out between merchants: everybody's first due event, then everybody's second,
 * ..., at most {@link MERCHANT_BATCH} each, endpoints that have been failing last within each turn.
 * One event per payment (its oldest due one), so a payment's events are never sent side by side.
 */
async function dueBatch(now: Date, run: DeliveryRun): Promise<DueRow[]> {
  const excluded = [
    ...run.failing,
    ...[...run.sent].filter(([, sent]) => sent >= MERCHANT_RUN).map(([pubkey]) => pubkey),
  ];
  // The columns are `timestamp` without zone, in UTC: compare with a value of the same type.
  const at = Prisma.sql`${now.toISOString().slice(0, -1)}::timestamp`;
  return db.$queryRaw<DueRow[]>`
    WITH due AS (
      SELECT e.id, e.next_attempt_at, e.attempts, m.pubkey, m.webhook_failures,
        row_number() OVER (
          PARTITION BY e.payment_id ORDER BY e.created_at, e.sequence, e.id
        ) AS in_payment
      FROM webhook_event e
      JOIN payment p ON p.id = e.payment_id
      JOIN merchant m ON m.pubkey = p.merchant_pubkey
      WHERE e.status = 'pending' AND e.next_attempt_at <= ${at}
        AND (m.webhook_paused_until IS NULL OR m.webhook_paused_until <= ${at})
        AND m.pubkey <> ALL(${excluded}::text[])
    ), turns AS (
      SELECT *, row_number() OVER (PARTITION BY pubkey ORDER BY next_attempt_at, id) AS turn
      FROM due WHERE in_payment = 1
    )
    SELECT id, next_attempt_at AS "nextAttemptAt", attempts, pubkey AS "merchantPubkey",
      webhook_failures AS "webhookFailures"
    FROM turns
    WHERE turn <= ${MERCHANT_BATCH}
    ORDER BY turn, webhook_failures > 0, next_attempt_at, id
    LIMIT ${DELIVERY_BATCH}`;
}

/**
 * Sends one batch of due webhook events ({@link dueBatch}, at most {@link DELIVERY_BATCH}, all in
 * parallel). Each attempt is claimed first by a compare-and-set on the `nextAttemptAt` this run
 * read, so overlapping runs never send the same attempt twice. A 2xx marks the event `delivered`;
 * anything else (another status, a redirect — never followed —, a timeout, a network error, a URL
 * that is refused) records the attempt and schedules the next after {@link RETRY_DELAYS_MS}, or marks
 * the event `failed` after the last. Pass the same `run` to every batch of a run.
 */
export async function deliverDue(
  now: Date = new Date(),
  { send = sendWebhook, run = newDeliveryRun() }: { send?: WebhookSender; run?: DeliveryRun } = {}
): Promise<DeliveryReport> {
  const due = await dueBatch(now, run);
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
  const rounds = new Map<string, { failuresBefore: number; delivered: boolean }>();
  outcomes.forEach((outcome, i) => {
    if (outcome.kind === "no_endpoint") report.noEndpoint++;
    if (outcome.kind === "abandoned") report.failed++;
    if (outcome.kind !== "sent") return;
    report.attempted++;
    report[outcome.status]++;
    const { merchantPubkey, webhookFailures } = due[i];
    run.sent.set(merchantPubkey, (run.sent.get(merchantPubkey) ?? 0) + 1);
    const round = rounds.get(merchantPubkey) ?? {
      failuresBefore: webhookFailures,
      delivered: false,
    };
    if (outcome.status === "delivered") round.delivered = true;
    rounds.set(merchantPubkey, round);
  });
  await Promise.all(
    [...rounds].map(async ([pubkey, { failuresBefore, delivered }]) => {
      if (!delivered) run.failing.add(pubkey);
      try {
        await recordRound(pubkey, delivered ? 0 : failuresBefore + 1, failuresBefore, now);
      } catch (error) {
        console.error("[webhooks] cannot record the endpoint's state", error);
      }
    })
  );
  return report;
}

/** How long an endpoint is left alone after `failures` failed rounds in a row; 0 for the first ones. */
export function endpointPauseMs(failures: number): number {
  if (failures < PAUSE_AFTER_ROUNDS) return 0;
  return Math.min(FIRST_PAUSE_MS * 2 ** (failures - PAUSE_AFTER_ROUNDS), MAX_PAUSE_MS);
}

async function recordRound(pubkey: string, failures: number, before: number, now: Date) {
  if (failures === before) return; // healthy, and it was
  const pause = endpointPauseMs(failures);
  await db.merchant.updateMany({
    where: { pubkey },
    data: {
      webhookFailures: failures,
      webhookPausedUntil: pause > 0 ? new Date(now.getTime() + pause) : null,
    },
  });
}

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

async function deliverOne(event: DueEvent, now: Date, send: WebhookSender): Promise<Outcome> {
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
          merchant: {
            select: {
              pubkey: true,
              webhookUrl: true,
              webhookSecretEnc: true,
              webhookAction: { select: SIGNED_ACTION_SELECT },
            },
          },
        },
      },
    },
  });
  const { merchant } = row.payment;
  const target = signedTarget(merchant);
  if (!target || !merchant.webhookSecretEnc) {
    // Nothing was sent: the claimed attempt is not counted.
    await db.webhookEvent.updateMany({
      where: { id: event.id, nextAttemptAt: lease },
      data: { status: "no_endpoint", nextAttemptAt: null, attempts: event.attempts },
    });
    return { kind: "no_endpoint" };
  }

  const result = await post(target, merchant, row.payload, now, send);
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

type Target = { url: string } | { error: string };
type Endpoint = {
  pubkey: string;
  webhookUrl: string | null;
  webhookSecretEnc: string | null;
  webhookAction: Parameters<typeof toSignedActionRecord>[0];
};

/**
 * Where the merchant's events go: the URL in the body of its signed `PUT /api/merchant/webhook`,
 * re-verified here, never the `webhook_url` column next to it, so writing to the database does not
 * redirect events. Null when the webhook is off.
 */
function signedTarget(merchant: Endpoint): Target | null {
  const signed = verifyMerchantWebhook(
    toSignedActionRecord(merchant.webhookAction),
    merchant.pubkey
  );
  if (signed.ok) return signed.body.webhookUrl ? { url: signed.body.webhookUrl } : null;
  if (!merchant.webhookUrl && !merchant.webhookAction) return null;
  return { error: "Webhook URL not signed by your key: save it again" };
}

/** One signed POST. Never follows a redirect; never reads the response body. */
async function post(
  target: Target,
  { pubkey, webhookSecretEnc }: Endpoint,
  body: string,
  now: Date,
  send: WebhookSender
): Promise<{ ok: boolean; httpStatus: number | null; error: string | null }> {
  const refused = (error: string) => ({ ok: false, httpStatus: null, error });
  if ("error" in target) return refused(target.error);
  let secret: string;
  try {
    secret = decryptString(webhookSecretEnc!, webhookSecretContext(pubkey));
  } catch (error) {
    // The operator's problem (keyring, or a value moved between rows), not the merchant's.
    console.error("[webhooks] webhook secret unavailable", pubkey, error);
    return refused("Webhook secret unavailable");
  }
  try {
    const { status } = await send({
      url: target.url,
      headers: {
        "content-type": "application/json",
        "user-agent": "AntigonePay-Webhooks/1",
        [SIGNATURE_HEADER]: signWebhook(secret, body, Math.floor(now.getTime() / 1000)),
      },
      body,
      timeoutMs: DELIVERY_TIMEOUT_MS,
    });
    const redirect = status >= 300 && status < 400;
    return {
      ok: status >= 200 && status < 300,
      httpStatus: status,
      error: redirect ? "Redirect not followed" : null,
    };
  } catch (error) {
    if (error instanceof WebhookTargetError) return refused(error.message);
    const name = error instanceof Error || error instanceof DOMException ? error.name : "";
    if (name === "TimeoutError" || name === "AbortError") {
      return refused(`Timed out after ${DELIVERY_TIMEOUT_MS / 1000} s`);
    }
    // When every address of a host fails, node's error has a code and no message.
    const { message, code } = error as { message?: string; code?: string };
    return refused(`Request failed: ${message || code || "unknown error"}`.slice(0, ERROR_MAX));
  }
}
