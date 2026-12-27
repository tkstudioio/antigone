import "server-only";

import { Prisma } from "@prisma/client";
import { db } from "@/db";
import { addFlags } from "@/lib/backend/mutations-sync";
import { SIGNED_ACTION_SELECT, toSignedActionRecord } from "@/lib/backend/signed-action-record";
import { PAYMENT_TERMS_SELECT, hasSealedTerms } from "@/lib/crypto/payment-seal";
import { AtRestError, decryptString, webhookSecretContext } from "@/lib/crypto/symmetric";
import { verifyMerchantWebhook } from "@/lib/merchant/settings";
import { buildHeldPayload, type OrderProblem } from "./events";
import { webhookErrorCode, type WebhookErrorCode } from "./errors";
import { sendWebhook, type WebhookRequest, type WebhookSender } from "./send";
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
/** A backstop above the sender's own timeout: no attempt outlives it, whatever the sender does. */
export const ATTEMPT_DEADLINE_MS = DELIVERY_TIMEOUT_MS + 1_000;

/**
 * Attempts in flight at once, in two lanes: endpoints whose last answer was quick and not a 5xx,
 * and all the others (slow, down, or never tried). Slow endpoints can only fill their own lane.
 */
export const RESPONSIVE_SLOTS = 20;
export const PROBATION_SLOTS = 5;
/** Both lanes: the most attempts in flight at once. */
export const DELIVERY_BATCH = RESPONSIVE_SLOTS + PROBATION_SLOTS;
/** Attempts in flight for one merchant: this many when responsive, else one. */
export const MERCHANT_SLOTS = 5;
/** An answer that takes longer than this puts the endpoint on probation, a 2xx included. */
export const SLOW_ANSWER_MS = 3_000;
/** Events handled per run for one merchant; the rest of its events wait for the next run. */
export const MERCHANT_RUN = 200;
/** Quick failures in a row after which a merchant is left alone until the next run. */
export const RUN_FAILURES = 3;

/**
 * After this many runs in a row in which an endpoint failed (no answer, or a 5xx), its RETRIES are
 * paused, longer each time. First attempts still go out: they are the probe that ends the pause.
 */
export const PAUSE_AFTER_FAILURES = 3;
const FIRST_PAUSE_MS = 15 * MINUTE;
const MAX_PAUSE_MS = 120 * MINUTE;

/** When an event whose payment cannot be read, or was changed, is looked at again. */
export const HOLD_RETRY_MS = 15 * MINUTE;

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
  /**
   * Events not sent, no attempt used, because the gateway cannot read the order or the merchant's endpoint,
   * or because the payment was changed in the database.
   */
  held: number;
};

type Health = { failures: number; pausedUntil: Date | null; responsive: boolean };

/** What a run knows about one merchant. */
type MerchantRun = {
  sent: number;
  inFlight: number;
  /** Left alone until the next run. */
  blocked: boolean;
  /** Quick failures in a row in this run. */
  failuresInRow: number;
  /** This run already added its one to `webhook_failures`. */
  counted: boolean;
  /** The lane: the row's value at first, then what this run saw. */
  responsive: boolean;
  /** The URL and secret the values below are about: another pair is another endpoint. */
  endpoint: { webhookActionId: number | null; webhookSecretEnc: string | null } | null;
  /** The stored health as this run last read or wrote it. */
  health: Health;
  /** The merchant's health writes, one after the other. */
  writes: Promise<void>;
};

/** What one tick keeps between its calls, so the caps hold for the whole run. */
export type DeliveryRun = {
  merchants: Map<string, MerchantRun>;
  /** Events this run failed to handle (a database error, or claimed by another run). */
  skipped: Set<string>;
  faultLogged: boolean;
  heldLogged: boolean;
};

export const newDeliveryRun = (): DeliveryRun => ({
  merchants: new Map(),
  skipped: new Set(),
  faultLogged: false,
  heldLogged: false,
});

type DueEvent = { id: string; nextAttemptAt: Date | null; attempts: number };
type DueRow = DueEvent & { paymentId: string; merchantPubkey: string; responsive: boolean };

/**
 * The next candidates of each lane, shared out between merchants by what they already had in this
 * run: a merchant with `n` attempts sent has its next event in turn `n + 1`, so nobody gets a second
 * attempt before everybody had a first one, however old or long their backlog is. One event per
 * payment (its oldest due one), none of a payment in `busy`, so they are never sent side by side.
 */
async function dueEvents(now: Date, run: DeliveryRun, busy: string[]): Promise<DueRow[]> {
  const known = [...run.merchants];
  const blocked = known.filter(([, m]) => m.blocked).map(([pubkey]) => pubkey);
  const sent = known.filter(([, m]) => m.sent > 0);
  // The columns are `timestamp` without zone, in UTC: compare with a value of the same type.
  const at = Prisma.sql`${now.toISOString().slice(0, -1)}::timestamp`;
  return db.$queryRaw<DueRow[]>`
    WITH due AS (
      SELECT e.id, e.next_attempt_at, e.attempts, e.payment_id, m.pubkey, m.webhook_responsive,
        row_number() OVER (
          PARTITION BY e.payment_id ORDER BY e.sequence NULLS FIRST, e.created_at, e.id
        ) AS in_payment
      FROM webhook_event e
      JOIN payment p ON p.id = e.payment_id
      JOIN merchant m ON m.pubkey = p.merchant_pubkey
      WHERE e.status = 'pending' AND e.next_attempt_at <= ${at}
        AND (m.webhook_paused_until IS NULL OR m.webhook_paused_until <= ${at} OR e.attempts = 0)
        AND m.pubkey <> ALL(${blocked}::text[])
        AND e.id <> ALL(${[...run.skipped]}::text[])
        AND e.payment_id <> ALL(${busy}::text[])
    ), turns AS (
      SELECT *, row_number() OVER (PARTITION BY pubkey ORDER BY next_attempt_at, id) AS turn
      FROM due WHERE in_payment = 1
    ), places AS (
      SELECT turns.*, row_number() OVER (
        PARTITION BY webhook_responsive
        ORDER BY turn + COALESCE(s.sent, 0), next_attempt_at, id
      ) AS place
      FROM turns
      LEFT JOIN unnest(
        ${sent.map(([pubkey]) => pubkey)}::text[], ${sent.map(([, m]) => m.sent)}::int[]
      ) AS s(pubkey, sent) USING (pubkey)
      WHERE turn <= ${MERCHANT_SLOTS}
    )
    SELECT id, next_attempt_at AS "nextAttemptAt", attempts, payment_id AS "paymentId",
      pubkey AS "merchantPubkey", webhook_responsive AS "responsive"
    FROM places
    WHERE place <= ${2 * RESPONSIVE_SLOTS}
    ORDER BY place`;
}

type DeliveryOptions = {
  send?: WebhookSender;
  run?: DeliveryRun;
  /** No attempt is started past this time (epoch ms). */
  deadline?: number;
  /** For tests: {@link SLOW_ANSWER_MS} and {@link ATTEMPT_DEADLINE_MS}. */
  slowMs?: number;
  attemptMs?: number;
};

/**
 * Sends the due webhook events until none is left or `deadline` passes, as a rolling pool: a slot
 * freed by one attempt is taken by the next at once, so nobody waits for the slowest request. Who
 * goes next: {@link dueEvents}; how many at once: the lanes above.
 *
 * Each attempt is claimed first by a compare-and-set on the `nextAttemptAt` this run read, so
 * overlapping runs never send the same attempt twice. A 2xx marks the event `delivered`; anything
 * else (another status, a redirect — never followed —, no answer, a URL that is refused) records the
 * attempt and schedules the next after {@link RETRY_DELAYS_MS}, or marks the event `failed` after the
 * last. Pass the same `run` to every call of a tick.
 */
export async function deliverDue(
  now: Date = new Date(),
  options: DeliveryOptions = {}
): Promise<DeliveryReport> {
  const { run = newDeliveryRun(), deadline = Infinity } = options;
  const report: DeliveryReport = {
    attempted: 0,
    delivered: 0,
    retrying: 0,
    failed: 0,
    noEndpoint: 0,
    held: 0,
  };
  const inFlight = new Set<Promise<void>>();
  const busy = new Set<string>();
  const lanes = { responsive: 0, probation: 0 };

  const start = (event: DueRow, merchant: MerchantRun, lane: keyof typeof lanes) => {
    lanes[lane]++;
    merchant.inFlight++;
    if (++merchant.sent >= MERCHANT_RUN) merchant.blocked = true;
    busy.add(event.paymentId);
    const work: Promise<void> = deliverOne(event, now, merchant, run, options)
      .catch((error) => {
        // A database error: the claim (if taken) lapses and the attempt is due again.
        console.error("[webhooks] delivery error", event.id, error);
        return "skipped" as const;
      })
      .then((outcome) => {
        lanes[lane]--;
        merchant.inFlight--;
        busy.delete(event.paymentId);
        inFlight.delete(work);
        if (outcome === "skipped") run.skipped.add(event.id);
        else if (outcome === "no_endpoint") report.noEndpoint++;
        else if (outcome === "abandoned") report.failed++;
        else if (outcome === "held") {
          report.held++;
          run.skipped.add(event.id);
        } else {
          report.attempted++;
          report[outcome]++;
        }
      });
    inFlight.add(work);
  };

  /** Starts what fits, in order; answers what only waits for a slot. */
  const startFrom = (queue: DueRow[]): DueRow[] =>
    queue.filter((event) => {
      const merchant = merchantRun(run, event);
      if (merchant.blocked || busy.has(event.paymentId)) return false;
      const lane = merchant.responsive ? "responsive" : "probation";
      const slots = merchant.responsive ? MERCHANT_SLOTS : 1;
      const laneSlots = merchant.responsive ? RESPONSIVE_SLOTS : PROBATION_SLOTS;
      if (merchant.inFlight >= slots || lanes[lane] >= laneSlots) return true;
      start(event, merchant, lane);
      return false;
    });

  let queue: DueRow[] = [];
  let open = true;
  for (;;) {
    if (open && Date.now() < deadline) {
      queue = startFrom(queue);
      if (lanes.responsive < RESPONSIVE_SLOTS || lanes.probation < PROBATION_SLOTS) {
        try {
          queue = startFrom(await dueEvents(now, run, [...busy]));
        } catch (error) {
          // The database: finish what is in flight, leave the rest to the next run.
          console.error("[webhooks] cannot read the due events", error);
          open = false;
        }
      }
    }
    if (inFlight.size === 0) return report;
    await Promise.race(inFlight);
  }
}

function merchantRun(run: DeliveryRun, { merchantPubkey, responsive }: DueRow): MerchantRun {
  let merchant = run.merchants.get(merchantPubkey);
  if (!merchant) {
    merchant = {
      sent: 0,
      inFlight: 0,
      blocked: false,
      failuresInRow: 0,
      counted: false,
      responsive,
      endpoint: null,
      health: { failures: 0, pausedUntil: null, responsive },
      writes: Promise.resolve(),
    };
    run.merchants.set(merchantPubkey, merchant);
  }
  return merchant;
}

/** How long retries are paused after `failures` failed runs in a row; 0 for the first ones. */
export function endpointPauseMs(failures: number): number {
  if (failures < PAUSE_AFTER_FAILURES) return 0;
  return Math.min(FIRST_PAUSE_MS * 2 ** (failures - PAUSE_AFTER_FAILURES), MAX_PAUSE_MS);
}

/**
 * Learns from an attempt. Only an endpoint that is DOWN (no answer, or a 5xx) counts as failing: a
 * 4xx is a server that is up and refuses this event, which says nothing about the next one. A URL
 * that was refused before sending says nothing either.
 */
async function learn(
  merchant: MerchantRun,
  pubkey: string,
  { httpStatus, error }: AttemptResult,
  elapsedMs: number,
  now: Date,
  slowMs: number
): Promise<void> {
  if (error?.startsWith("url_") || error === "not_public_address") return;
  const quick = elapsedMs <= slowMs;
  const up = httpStatus !== null && httpStatus < 500;
  merchant.responsive = up && quick;
  let count = false;
  if (up) {
    merchant.failuresInRow = 0;
    merchant.counted = false;
  } else {
    merchant.failuresInRow++;
    if (!quick || merchant.failuresInRow >= RUN_FAILURES) merchant.blocked = true;
    count = !merchant.counted;
    merchant.counted = true;
  }
  const { endpoint, responsive } = merchant;
  merchant.writes = merchant.writes.then(async () => {
    const before = merchant.health;
    const failures = up ? 0 : before.failures + (count ? 1 : 0);
    const pause = endpointPauseMs(failures);
    const next: Health = {
      failures,
      responsive,
      pausedUntil:
        failures === before.failures
          ? before.pausedUntil
          : pause > 0
            ? new Date(now.getTime() + pause)
            : null,
    };
    if (next.failures === before.failures && next.responsive === before.responsive) return;
    // Only over the state this was judged on: a new URL or secret, or another run, wins.
    const { count: written } = await db.merchant.updateMany({
      where: { pubkey, webhookFailures: before.failures, ...endpoint },
      data: {
        webhookFailures: next.failures,
        webhookPausedUntil: next.pausedUntil,
        webhookResponsive: next.responsive,
      },
    });
    if (written === 1) merchant.health = next;
  });
  merchant.writes = merchant.writes.catch((error) =>
    console.error("[webhooks] cannot record the endpoint's state", error)
  );
  await merchant.writes;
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

type Outcome =
  | "delivered"
  | "retrying"
  | "failed"
  | "no_endpoint"
  /** The last attempt was interrupted: the event is marked `failed` without another send. */
  | "abandoned"
  /** The gateway cannot decrypt the secret: nothing sent, no attempt used, still due. */
  | "held"
  | "skipped";

const MERCHANT_SELECT = {
  pubkey: true,
  webhookUrl: true,
  webhookSecretEnc: true,
  webhookActionId: true,
  webhookFailures: true,
  webhookPausedUntil: true,
  webhookResponsive: true,
  webhookAction: { select: SIGNED_ACTION_SELECT },
} satisfies Prisma.MerchantSelect;

/**
 * What the event says, or why it cannot be sent. The payment must still be the one created, so that an event
 * is not sent to whoever the payment was made to belong to since.
 */
async function openPayload(
  event: DueRow
): Promise<{ payload: string; merchantPubkey: string } | OrderProblem> {
  try {
    const terms = await db.payment.findUniqueOrThrow({
      where: { id: event.paymentId },
      select: PAYMENT_TERMS_SELECT,
    });
    if (!hasSealedTerms(terms)) return "altered";
    const { payload } = await db.webhookEvent.findUniqueOrThrow({
      where: { id: event.id },
      select: { payload: true },
    });
    const { merchantPubkey } = terms;
    if (payload !== null) return { payload, merchantPubkey };
    const built = await buildHeldPayload(db, event.id);
    return typeof built === "string" ? built : { ...built, merchantPubkey };
  } catch (error) {
    if (!(error instanceof AtRestError)) throw error;
    return error.missingKey ? "unreadable" : "altered";
  }
}

/** The merchant's endpoint: its signed URL and secret. Throws `AtRestError` when they do not open. */
async function openEndpoint(pubkey: string) {
  const merchant = await db.merchant.findUniqueOrThrow({
    where: { pubkey },
    select: MERCHANT_SELECT,
  });
  const target = signedTarget(merchant);
  let secret: string | null = null;
  if (target && merchant.webhookSecretEnc) {
    const context = webhookSecretContext(merchant.pubkey);
    try {
      secret = decryptString(merchant.webhookSecretEnc, context);
    } catch (error) {
      throw new AtRestError((error as Error).message, context);
    }
  }
  return { target, secret, merchant };
}

async function deliverOne(
  event: DueRow,
  now: Date,
  state: MerchantRun,
  run: DeliveryRun,
  options: DeliveryOptions
): Promise<Outcome> {
  const { send = sendWebhook, slowMs = SLOW_ANSWER_MS, attemptMs = ATTEMPT_DEADLINE_MS } = options;
  // The event as this run read it: every write before the claim is a compare-and-set on it.
  const asRead = {
    id: event.id,
    status: "pending",
    nextAttemptAt: event.nextAttemptAt,
    attempts: event.attempts,
  } as const;
  const close = async (status: "failed" | "no_endpoint") => {
    const data = { status, nextAttemptAt: null };
    return (await db.webhookEvent.updateMany({ where: asRead, data })).count === 1;
  };
  if (event.attempts >= MAX_ATTEMPTS) {
    // The last attempt was claimed and interrupted (its claim lapsed): nothing is left to try.
    return (await close("failed")) ? "abandoned" : "skipped";
  }

  // Everything encrypted is read before the claim, so an event that cannot be sent uses no attempt.
  const opened = await openPayload(event);
  if (typeof opened === "string") {
    // Only this event: the merchant's others go out. Out of the way for a while, then looked at again.
    await db.webhookEvent.updateMany({
      where: asRead,
      data: { nextAttemptAt: new Date(now.getTime() + HOLD_RETRY_MS) },
    });
    if (opened === "altered") await addFlags(event.paymentId, ["altered"]);
    if (!run.heldLogged) {
      run.heldLogged = true;
      console.error(`[webhooks] event held, its payment is ${opened}. First one:`, event.id);
    }
    return "held";
  }
  const { payload } = opened;
  let endpoint: Awaited<ReturnType<typeof openEndpoint>>;
  try {
    endpoint = await openEndpoint(opened.merchantPubkey);
  } catch (error) {
    if (!(error instanceof AtRestError)) throw error;
    // The gateway's fault (keyring, or a value moved between rows), not the endpoint's: before any
    // claim, so no attempt is used and the event goes out once the operator has fixed it.
    state.blocked = true;
    if (!run.faultLogged) {
      run.faultLogged = true;
      console.error(
        "[webhooks] cannot decrypt a webhook secret or URL: its events wait until it is fixed" +
          " (AT_REST_KEY, AT_REST_KEY_PREVIOUS, `pnpm secrets:reencrypt`). First merchant:",
        event.merchantPubkey,
        error.message
      );
    }
    return "held";
  }
  const { target, secret, merchant } = endpoint;
  const { webhookActionId, webhookSecretEnc } = merchant;
  if (!target || !secret) return (await close("no_endpoint")) ? "no_endpoint" : "skipped";
  if (
    state.endpoint?.webhookActionId !== webhookActionId ||
    state.endpoint.webhookSecretEnc !== webhookSecretEnc
  ) {
    state.endpoint = { webhookActionId, webhookSecretEnc };
    state.counted = false;
    state.failuresInRow = 0;
    state.health = {
      failures: merchant.webhookFailures,
      pausedUntil: merchant.webhookPausedUntil,
      responsive: merchant.webhookResponsive,
    };
  }

  const claim = await claimAttempt(event, now);
  if (!claim) return "skipped";
  const { attempt, lease } = claim;

  const started = Date.now();
  const result = await post(target, secret, payload, now, send, attemptMs);
  await learn(state, merchant.pubkey, result, Date.now() - started, now, slowMs);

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
  return status;
}

type Target = { url: string } | { error: WebhookErrorCode };
type Endpoint = {
  pubkey: string;
  webhookUrl: string | null;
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
  return { error: "url_not_signed" };
}

type AttemptResult = { ok: boolean; httpStatus: number | null; error: WebhookErrorCode | null };

/** One signed POST, over within `attemptMs` even if the sender never settles. */
async function post(
  target: Target,
  secret: string,
  body: string,
  now: Date,
  send: WebhookSender,
  attemptMs: number
): Promise<AttemptResult> {
  if ("error" in target) return { ok: false, httpStatus: null, error: target.error };
  let timer: NodeJS.Timeout | undefined;
  const overdue = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new DOMException("Overdue", "TimeoutError")), attemptMs);
  });
  const request: WebhookRequest = {
    url: target.url,
    headers: {
      "content-type": "application/json",
      "user-agent": "AntigonePay-Webhooks/1",
      [SIGNATURE_HEADER]: signWebhook(secret, body, Math.floor(now.getTime() / 1000)),
    },
    body,
    timeoutMs: DELIVERY_TIMEOUT_MS,
  };
  try {
    const { status } = await Promise.race([send(request), overdue]);
    const redirect = status >= 300 && status < 400;
    return {
      ok: status >= 200 && status < 300,
      httpStatus: status,
      error: redirect ? "redirect" : null,
    };
  } catch (error) {
    return { ok: false, httpStatus: null, error: webhookErrorCode(error) };
  } finally {
    clearTimeout(timer);
  }
}
