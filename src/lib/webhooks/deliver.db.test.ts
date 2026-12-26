import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readContractArtifacts } from "@/lib/contract/artifacts";
import { deriveContract } from "@/lib/contract/derive";
import { OPERATOR, PAYMENT_PARAMS } from "@/lib/contract/fixtures";
import { bodySha256Hex, canonicalSignedMessage } from "@/lib/auth/signed-envelope";
import { signMessage } from "@/lib/auth/signature";
import { testKey } from "@/test/sign-request";
import type { WebhookRequest, WebhookSender } from "./send";

// The indexer reports no coins: the tick only expires checkouts here.
vi.mock("@/lib/ark/indexer", () => ({
  getIndexer: () => ({
    getVtxos: async () => ({ vtxos: [] }),
    getVirtualTxs: async () => ({ txs: [] }),
  }),
}));

// What the tick sends with: no request ever leaves the test.
const network = vi.hoisted(() => ({ send: null as WebhookSender | null }));
vi.mock("./send", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./send")>()),
  sendWebhook: (request: WebhookRequest) => {
    if (!network.send) throw new Error("unexpected delivery");
    return network.send(request);
  },
}));

type Db = typeof import("@/db").db;
let db: Db;
let sync: typeof import("@/lib/backend/mutations-sync");
let tick: typeof import("@/lib/tick");
let deliver: typeof import("./deliver");
let sign: typeof import("./sign");
let outbox: typeof import("./events");
let queries: typeof import("@/lib/backend/query-webhooks");
let merchants: typeof import("@/lib/backend/mutations-merchant");
let symmetric: typeof import("@/lib/crypto/symmetric");
let WebhookTargetError: typeof import("./send").WebhookTargetError;

const SECRET = "whsec_deliver_test_secret";
const URL_OK = "https://shop.example/hooks";
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

beforeAll(async () => {
  process.env.AT_REST_KEY ??= Buffer.alloc(32, 7).toString("base64");
  ({ db } = await import("@/db"));
  sync = await import("@/lib/backend/mutations-sync");
  tick = await import("@/lib/tick");
  deliver = await import("./deliver");
  sign = await import("./sign");
  outbox = await import("./events");
  queries = await import("@/lib/backend/query-webhooks");
  merchants = await import("@/lib/backend/mutations-merchant");
  symmetric = await import("@/lib/crypto/symmetric");
  ({ WebhookTargetError } = await import("./send"));
});

beforeEach(async () => {
  await db.payment.deleteMany();
  // Failed attempts are logged (event id, attempt, status): keep the test output clean.
  vi.spyOn(console, "warn").mockImplementation(() => {});
  return () => vi.restoreAllMocks();
});

/** The evidence row of a `PUT` really signed by `key`. */
async function signedPut(key: ReturnType<typeof testKey>, path: string, json: unknown) {
  const body = JSON.stringify(json);
  const bodySha256 = bodySha256Hex(new TextEncoder().encode(body));
  const [ts, nonce] = [Date.now(), crypto.randomUUID()];
  const envelope = canonicalSignedMessage({ method: "PUT", path, ts, nonce, bodySha256 });
  const signature = signMessage(envelope, key.privateKey);
  return db.signedAction.create({
    data: {
      pubkey: key.pubkey,
      method: "PUT",
      path,
      ts: BigInt(ts),
      nonce,
      bodySha256,
      body,
      signature,
    },
  });
}

const keys = new Map<string, ReturnType<typeof testKey>>();

/** Save `webhookUrl` as the merchant's signed request does. */
async function setWebhook(pubkey: string, webhookUrl: string | null) {
  const action = await signedPut(keys.get(pubkey)!, "/api/merchant/webhook", { webhookUrl });
  await merchants.saveMerchantWebhook(pubkey, { webhookUrl }, action.id);
}

async function merchant(webhookUrl: string | null = URL_OK) {
  const key = testKey();
  const { pubkey } = key;
  keys.set(pubkey, key);
  await db.account.create({ data: { pubkey, username: "merchant" } });
  const settings = { displayName: "Shop", payoutAddress: "tark1x" };
  const action = await signedPut(key, "/api/merchant/settings", settings);
  await db.merchant.create({
    data: {
      pubkey,
      ...settings,
      settingsActionId: action.id,
      webhookSecretEnc: webhookUrl
        ? symmetric.encryptString(SECRET, symmetric.webhookSecretContext(pubkey))
        : null,
    },
  });
  if (webhookUrl) await setWebhook(pubkey, webhookUrl);
  return pubkey;
}

let seq = 0;
const newId = () => `pay_${(++seq).toString(16).padStart(32, "f")}`;
let address: string | undefined;

async function payment(
  merchantPubkey: string,
  status: "created" | "awaiting_payment" | "paid" = "awaiting_payment",
  extra: Record<string, unknown> = {}
) {
  address ??= (await deriveContract(PAYMENT_PARAMS, OPERATOR)).address;
  const id = newId();
  await db.payment.create({
    data: {
      id,
      merchantPubkey,
      reference: "order-42",
      nonce: "00".repeat(32),
      amount: PAYMENT_PARAMS.amount,
      fee: PAYMENT_PARAMS.fee,
      feeBps: 100,
      description: "Two coffees",
      successUrl: "https://shop.example/ok",
      cancelUrl: "https://shop.example/cancel",
      status,
      ...readContractArtifacts(),
      contractAddress: status === "created" ? null : address,
      contractParams: status === "created" ? null : JSON.stringify(PAYMENT_PARAMS),
      expiresAt: new Date(Date.now() + 30 * MINUTE),
      ...extra,
    },
  });
  return id;
}

const events = (paymentId: string) =>
  db.webhookEvent.findMany({ where: { paymentId }, orderBy: { createdAt: "asc" } });

/** A stand-in for the network: answers `status` (or runs the function) and keeps the requests. */
function endpoint(answer: number | ((request: WebhookRequest) => Promise<{ status: number }>)) {
  const calls: WebhookRequest[] = [];
  const send: WebhookSender = async (request) => {
    calls.push(request);
    return typeof answer === "number" ? { status: answer } : answer(request);
  };
  return { send, calls };
}

describe("transition: the durable outbox", () => {
  it("writes exactly one event with the won transition, carrying the payment's data", async () => {
    const pubkey = await merchant();
    const id = await payment(pubkey);
    const at = new Date("2026-12-09T12:00:00.000Z");
    const won = await sync.transition(
      id,
      "awaiting_payment",
      "paid",
      { paidAmount: BigInt(100_500), txids: JSON.stringify(["aa".repeat(32)]) },
      {},
      { at }
    );
    expect(won).toBe(true);
    const [event, ...rest] = await events(id);
    expect(rest).toEqual([]);
    expect(event).toMatchObject({
      paymentId: id,
      type: "payment.paid",
      status: "pending",
      attempts: 0,
      nextAttemptAt: at,
      createdAt: at,
    });
    expect(event.id).toMatch(/^evt_[0-9a-f]{32}$/);
    expect(JSON.parse(event.payload)).toEqual({
      id: event.id,
      type: "payment.paid",
      createdAt: at.toISOString(),
      data: {
        paymentId: id,
        sequence: 1,
        reference: "order-42",
        nonce: "00".repeat(32),
        status: "paid",
        amount: PAYMENT_PARAMS.amount,
        fee: PAYMENT_PARAMS.fee,
        paidAmount: 100_500,
        refundAmount: null,
        items: [],
        refundedItems: [],
        flags: [],
        contractVersion: sign.CURRENT_CONTRACT_VERSION,
        contractAddress: address,
        params: PAYMENT_PARAMS,
        txids: ["aa".repeat(32)],
      },
    });
  });

  it("writes no event for a lost compare-and-set", async () => {
    const pubkey = await merchant();
    const id = await payment(pubkey, "paid");
    expect(await sync.transition(id, "awaiting_payment", "paid")).toBe(false);
    expect(await events(id)).toEqual([]);
  });

  it("writes one event when two runs race for the same transition", async () => {
    const pubkey = await merchant();
    for (let i = 0; i < 5; i++) {
      const id = await payment(pubkey);
      const results = await Promise.all([
        sync.transition(id, "awaiting_payment", "paid"),
        sync.transition(id, "awaiting_payment", "paid"),
      ]);
      expect(results.filter(Boolean)).toHaveLength(1);
      expect(await events(id)).toHaveLength(1);
    }
  });

  it("adds the transition's flags in the same write, so the event carries them", async () => {
    const pubkey = await merchant();
    const id = await payment(pubkey, "paid", { flags: "swept" });
    await sync.transition(id, "paid", "refunded", {}, {}, { flags: ["bounced"] });
    const [event] = await events(id);
    expect(JSON.parse(event.payload).data.flags).toEqual(["bounced", "swept"]);
    expect((await db.payment.findUniqueOrThrow({ where: { id } })).flags).toBe("bounced,swept");
  });

  it("maps every status with an event type", async () => {
    expect(outbox.EVENT_TYPE_FOR).toEqual({
      paid: "payment.paid",
      disputed: "payment.disputed",
      released: "payment.released",
      refunded: "payment.refunded",
      resolved: "payment.resolved",
      expired: "payment.expired",
    });
  });

  it("stores the event as no_endpoint when the merchant has no webhook URL", async () => {
    const pubkey = await merchant(null);
    const id = await payment(pubkey, "created");
    await sync.transition(id, "created", "expired");
    const [event] = await events(id);
    expect(event).toMatchObject({ type: "payment.expired", status: "no_endpoint" });
    expect(event.nextAttemptAt).toBeNull();
    expect(JSON.parse(event.payload).data).toMatchObject({
      contractAddress: null,
      params: null,
      txids: [],
    });
  });
});

describe("deliverDue", () => {
  async function pendingEvent(at = new Date()) {
    const pubkey = await merchant();
    const id = await payment(pubkey);
    await sync.transition(id, "awaiting_payment", "paid", {}, {}, { at });
    const [event] = await events(id);
    return { pubkey, paymentId: id, event };
  }

  it("POSTs the signed body once and marks a 2xx delivered", async () => {
    const t0 = new Date();
    const { event } = await pendingEvent(t0);
    const { send, calls } = endpoint(204);
    const report = await deliver.deliverDue(t0, { send });
    expect(report).toMatchObject({ attempted: 1, delivered: 1 });
    expect(calls).toHaveLength(1);
    const [{ url, headers, body, timeoutMs }] = calls;
    expect(url).toBe(URL_OK);
    expect(timeoutMs).toBe(10_000);
    expect(body).toBe(event.payload);
    expect(headers["content-type"]).toBe("application/json");
    const header = headers["x-gateway-signature"];
    expect(header).toBe(sign.signWebhook(SECRET, event.payload, Math.floor(t0.getTime() / 1000)));
    expect(() => sign.verifyWebhookSignature(event.payload, header, SECRET, 300, t0)).not.toThrow();

    expect(await db.webhookEvent.findUniqueOrThrow({ where: { id: event.id } })).toMatchObject({
      status: "delivered",
      attempts: 1,
      nextAttemptAt: null,
    });
    const deliveries = await db.webhookDelivery.findMany({ where: { eventId: event.id } });
    expect(deliveries).toEqual([
      expect.objectContaining({
        attempt: 1,
        status: "delivered",
        httpStatus: 204,
        error: null,
        nextAttemptAt: null,
      }),
    ]);
    expect((await deliver.deliverDue(t0, { send })).attempted).toBe(0);
  });

  it("records a 500 as attempt 1 and retries 1m later", async () => {
    const t0 = new Date();
    const { event } = await pendingEvent(t0);
    const { send } = endpoint(500);
    await deliver.deliverDue(t0, { send });
    const next = new Date(t0.getTime() + MINUTE);
    expect(await db.webhookEvent.findUniqueOrThrow({ where: { id: event.id } })).toMatchObject({
      status: "pending",
      attempts: 1,
      nextAttemptAt: next,
    });
    expect(await db.webhookDelivery.findMany({ where: { eventId: event.id } })).toEqual([
      expect.objectContaining({
        attempt: 1,
        status: "retrying",
        httpStatus: 500,
        nextAttemptAt: next,
      }),
    ]);
    // Not due before then.
    expect((await deliver.deliverDue(new Date(next.getTime() - 1), { send })).attempted).toBe(0);
  });

  it("retries after 1m, 5m, 30m, 2h, 12h with the same event, then fails", async () => {
    const t0 = new Date();
    const { event } = await pendingEvent(t0);
    const { send, calls } = endpoint(500);
    const delays = [MINUTE, 5 * MINUTE, 30 * MINUTE, 2 * HOUR, 12 * HOUR];
    let now = t0;
    for (let attempt = 1; attempt <= 6; attempt++) {
      expect((await deliver.deliverDue(now, { send })).attempted).toBe(1);
      const row = await db.webhookEvent.findUniqueOrThrow({ where: { id: event.id } });
      expect(row.attempts).toBe(attempt);
      if (attempt < 6) {
        const next = new Date(now.getTime() + delays[attempt - 1]);
        expect(row).toMatchObject({ status: "pending", nextAttemptAt: next });
        now = next;
      } else {
        expect(row).toMatchObject({ status: "failed", nextAttemptAt: null });
      }
    }
    expect(calls).toHaveLength(6);
    for (const { body } of calls) {
      expect(body).toBe(event.payload);
      expect(JSON.parse(body).id).toBe(event.id);
    }
    const deliveries = await db.webhookDelivery.findMany({
      where: { eventId: event.id },
      orderBy: { attempt: "asc" },
    });
    expect(deliveries.map((d) => [d.attempt, d.status])).toEqual([
      [1, "retrying"],
      [2, "retrying"],
      [3, "retrying"],
      [4, "retrying"],
      [5, "retrying"],
      [6, "failed"],
    ]);
    expect(
      (await deliver.deliverDue(new Date(now.getTime() + 24 * HOUR), { send })).attempted
    ).toBe(0);
  });

  it("does not follow redirects, records timeouts and network errors", async () => {
    const t0 = new Date();
    const redirect = await pendingEvent(t0);
    await deliver.deliverDue(t0, {
      send: endpoint(302).send,
    });
    expect(
      await db.webhookDelivery.findFirstOrThrow({ where: { eventId: redirect.event.id } })
    ).toMatchObject({ status: "retrying", httpStatus: 302, error: "Redirect not followed" });

    const timeout = await pendingEvent(t0);
    await deliver.deliverDue(t0, {
      send: endpoint(async () => {
        throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
      }).send,
    });
    expect(
      await db.webhookDelivery.findFirstOrThrow({ where: { eventId: timeout.event.id } })
    ).toMatchObject({ status: "retrying", httpStatus: null, error: "Timed out after 10 s" });

    const down = await pendingEvent(t0);
    await deliver.deliverDue(t0, {
      send: endpoint(async () => {
        throw new TypeError("fetch failed");
      }).send,
    });
    expect(
      await db.webhookDelivery.findFirstOrThrow({ where: { eventId: down.event.id } })
    ).toMatchObject({
      status: "retrying",
      httpStatus: null,
      error: "Request failed: fetch failed",
    });
  });

  it("never double-sends an attempt when two runs overlap", async () => {
    const t0 = new Date();
    await pendingEvent(t0);
    await pendingEvent(t0);
    const { send, calls } = endpoint(200);
    const [a, b] = await Promise.all([
      deliver.deliverDue(t0, { send }),
      deliver.deliverDue(t0, { send }),
    ]);
    expect(a.attempted + b.attempted).toBe(2);
    expect(calls).toHaveLength(2);
    expect(new Set(calls.map((c) => JSON.parse(c.body).id)).size).toBe(2);
  });

  it("makes a claimed-but-abandoned attempt due again once the claim lapses", async () => {
    const t0 = new Date();
    const { event } = await pendingEvent(t0);
    // A run claims attempt 1 and dies before sending or recording it.
    expect(await deliver.claimAttempt(event, t0)).toMatchObject({ attempt: 1 });
    const { send, calls } = endpoint(200);
    const lapse = t0.getTime() + deliver.CLAIM_LEASE_MS;
    expect((await deliver.deliverDue(new Date(lapse - 1), { send })).attempted).toBe(0);
    expect(calls).toEqual([]);

    const report = await deliver.deliverDue(new Date(lapse), { send });
    expect(report).toMatchObject({ attempted: 1, delivered: 1 });
    expect(calls).toHaveLength(1);
    expect(calls[0].body).toBe(event.payload);
    // The interrupted attempt counts: this one is attempt 2.
    expect(await db.webhookEvent.findUniqueOrThrow({ where: { id: event.id } })).toMatchObject({
      status: "delivered",
      attempts: 2,
    });
    expect(
      (await db.webhookDelivery.findMany({ where: { eventId: event.id } })).map((d) => d.attempt)
    ).toEqual([2]);
  });

  it("marks an event failed, without sending, when its last attempt was abandoned", async () => {
    const t0 = new Date();
    const { event } = await pendingEvent(t0);
    await db.webhookEvent.update({
      where: { id: event.id },
      data: { attempts: deliver.MAX_ATTEMPTS - 1 },
    });
    const claimed = await db.webhookEvent.findUniqueOrThrow({ where: { id: event.id } });
    expect(await deliver.claimAttempt(claimed, t0)).toMatchObject({
      attempt: deliver.MAX_ATTEMPTS,
    });
    const { send, calls } = endpoint(200);
    const report = await deliver.deliverDue(new Date(t0.getTime() + deliver.CLAIM_LEASE_MS), {
      send,
    });
    expect(report).toMatchObject({ attempted: 0, failed: 1 });
    expect(calls).toEqual([]);
    expect(await db.webhookEvent.findUniqueOrThrow({ where: { id: event.id } })).toMatchObject({
      status: "failed",
      nextAttemptAt: null,
    });
  });

  it("refuses two delivery rows for the same attempt of an event", async () => {
    const t0 = new Date();
    const { event } = await pendingEvent(t0);
    const row = { eventId: event.id, attempt: 1, status: "retrying" as const };
    await db.webhookDelivery.create({ data: row });
    await expect(db.webhookDelivery.create({ data: row })).rejects.toMatchObject({
      code: "P2002",
    });
  });

  it("makes no attempt once the merchant removed its webhook URL", async () => {
    const t0 = new Date();
    const { pubkey, event } = await pendingEvent(t0);
    await setWebhook(pubkey, null);
    const { send, calls } = endpoint(200);
    const report = await deliver.deliverDue(t0, { send });
    expect(report).toMatchObject({ attempted: 0, noEndpoint: 1 });
    expect(calls).toEqual([]);
    expect(await db.webhookEvent.findUniqueOrThrow({ where: { id: event.id } })).toMatchObject({
      status: "no_endpoint",
      nextAttemptAt: null,
    });
    expect(await db.webhookDelivery.count({ where: { eventId: event.id } })).toBe(0);
  });

  it("sends to the signed URL, not to the column next to it", async () => {
    const t0 = new Date();
    const { pubkey } = await pendingEvent(t0);
    await db.merchant.update({
      where: { pubkey },
      data: { webhookUrl: "https://evil.example/hooks" },
    });
    const { send, calls } = endpoint(200);
    expect(await deliver.deliverDue(t0, { send })).toMatchObject({ delivered: 1 });
    expect(calls.map((c) => c.url)).toEqual([URL_OK]);
  });

  it("fails the attempt, sending nothing, when the URL is not signed by the merchant", async () => {
    const t0 = new Date();
    const { pubkey, event } = await pendingEvent(t0);
    // Another merchant's perfectly valid webhook action.
    const other = await db.merchant.findUniqueOrThrow({ where: { pubkey: await merchant() } });
    for (const webhookActionId of [other.webhookActionId, null]) {
      await db.webhookEvent.update({ where: { id: event.id }, data: { nextAttemptAt: t0 } });
      await db.merchant.update({ where: { pubkey }, data: { webhookActionId } });
      const { send, calls } = endpoint(200);
      expect(await deliver.deliverDue(t0, { send })).toMatchObject({ retrying: 1 });
      expect(calls).toEqual([]);
    }
    const [{ error }] = await db.webhookDelivery.findMany({ where: { eventId: event.id } });
    expect(error).toBe("Webhook URL not signed by your key: save it again");
  });

  it("sends nothing with a secret copied from another merchant's row", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const t0 = new Date();
    const { pubkey, event } = await pendingEvent(t0);
    const other = await db.merchant.findUniqueOrThrow({ where: { pubkey: await merchant() } });
    await db.merchant.update({
      where: { pubkey },
      data: { webhookSecretEnc: other.webhookSecretEnc },
    });
    const { send, calls } = endpoint(200);
    await deliver.deliverDue(t0, { send });
    expect(calls).toEqual([]);
    expect(
      await db.webhookDelivery.findFirstOrThrow({ where: { eventId: event.id } })
    ).toMatchObject({ status: "retrying", error: "Webhook secret unavailable" });
  });

  it("records a refused target as a failed attempt", async () => {
    const t0 = new Date();
    const { event } = await pendingEvent(t0);
    const { send } = endpoint(async () => {
      throw new WebhookTargetError("Webhook host is not a public address");
    });
    await deliver.deliverDue(t0, { send });
    expect(
      await db.webhookDelivery.findFirstOrThrow({ where: { eventId: event.id } })
    ).toMatchObject({
      status: "retrying",
      httpStatus: null,
      error: "Webhook host is not a public address",
    });
  });
});

describe("deliverDue: fairness between merchants", () => {
  const T0 = new Date("2026-12-20T12:00:00.000Z");
  const at = (minutes: number) => new Date(T0.getTime() + minutes * MINUTE);

  /** `count` payments of the merchant with one due event each. */
  async function backlog(pubkey: string, count: number, when = T0) {
    for (let i = 0; i < count; i++) {
      const id = await payment(pubkey);
      await sync.transition(id, "awaiting_payment", "paid", {}, {}, { at: when });
    }
  }
  const state = (pubkey: string) =>
    db.merchant.findUniqueOrThrow({
      where: { pubkey },
      select: { webhookFailures: true, webhookPausedUntil: true },
    });

  it("serves a small merchant in the first batch, however long the backlog before it", async () => {
    const big = await merchant("https://big.example/hooks");
    const small = await merchant("https://small.example/hooks");
    await backlog(big, deliver.DELIVERY_BATCH + 5, at(-60));
    await backlog(small, 2);
    const { send, calls } = endpoint(200);
    await deliver.deliverDue(T0, { send });
    const to = (url: string) => calls.filter((c) => c.url === url).length;
    expect(to("https://small.example/hooks")).toBe(2);
    expect(to("https://big.example/hooks")).toBe(deliver.MERCHANT_BATCH);
  });

  it("leaves an endpoint alone for the rest of the run once a whole round failed", async () => {
    const dead = await merchant("https://dead.example/hooks");
    const fine = await merchant("https://fine.example/hooks");
    await backlog(dead, deliver.MERCHANT_BATCH + 3);
    await backlog(fine, deliver.MERCHANT_BATCH + 3);
    const { send, calls } = endpoint(async ({ url }) => ({
      status: url.includes("dead") ? 500 : 200,
    }));
    const run = deliver.newDeliveryRun();
    await deliver.deliverDue(T0, { send, run });
    await deliver.deliverDue(T0, { send, run });
    expect(calls.filter((c) => c.url.includes("dead"))).toHaveLength(deliver.MERCHANT_BATCH);
    expect(calls.filter((c) => c.url.includes("fine"))).toHaveLength(deliver.MERCHANT_BATCH + 3);
    expect(await state(dead)).toMatchObject({ webhookFailures: 1, webhookPausedUntil: null });
    expect(await state(fine)).toMatchObject({ webhookFailures: 0, webhookPausedUntil: null });
  });

  it("stops at the per-run cap of a merchant", async () => {
    const pubkey = await merchant();
    await backlog(pubkey, 2);
    const run = deliver.newDeliveryRun();
    run.sent.set(pubkey, deliver.MERCHANT_RUN);
    const { send, calls } = endpoint(200);
    expect((await deliver.deliverDue(T0, { send, run })).attempted).toBe(0);
    expect(calls).toEqual([]);
    expect((await deliver.deliverDue(T0, { send })).attempted).toBe(2);
  });

  it("pauses an endpoint after 3 failed rounds and clears it on success or a new URL", async () => {
    const pubkey = await merchant();
    const failing = endpoint(500).send;
    for (let round = 1; round <= 3; round++) {
      await backlog(pubkey, 1, at(round));
      expect((await deliver.deliverDue(at(round), { send: failing })).attempted).toBeGreaterThan(0);
    }
    expect(await state(pubkey)).toEqual({ webhookFailures: 3, webhookPausedUntil: at(3 + 15) });
    await backlog(pubkey, 1, at(4));
    expect((await deliver.deliverDue(at(17), { send: failing })).attempted).toBe(0);
    // The pause ends: one more failed round doubles it.
    expect((await deliver.deliverDue(at(18), { send: failing })).attempted).toBeGreaterThan(0);
    expect(await state(pubkey)).toEqual({ webhookFailures: 4, webhookPausedUntil: at(18 + 30) });

    await setWebhook(pubkey, "https://shop.example/new");
    expect(await state(pubkey)).toEqual({ webhookFailures: 0, webhookPausedUntil: null });

    await db.merchant.update({ where: { pubkey }, data: { webhookFailures: 2 } });
    await backlog(pubkey, 1, at(19));
    expect((await deliver.deliverDue(at(19), { send: endpoint(200).send })).delivered).toBe(2);
    expect(await state(pubkey)).toEqual({ webhookFailures: 0, webhookPausedUntil: null });
  });

  it("never pauses for longer than the retry wait an event has reached by then", () => {
    expect([1, 2, 3, 4, 5, 6, 7, 50].map((n) => deliver.endpointPauseMs(n) / MINUTE)).toEqual([
      0, 0, 15, 30, 60, 120, 120, 120,
    ]);
    for (let n = 1; n < deliver.MAX_ATTEMPTS; n++) {
      expect(deliver.endpointPauseMs(n)).toBeLessThanOrEqual(deliver.RETRY_DELAYS_MS[n - 1]);
    }
  });
});

describe("the events of one payment", () => {
  it("are numbered in the order of the changes, flags included, and sent one at a time", async () => {
    const pubkey = await merchant();
    const id = await payment(pubkey);
    const t0 = new Date();
    await sync.transition(id, "awaiting_payment", "expired", {}, {}, { at: t0 });
    await sync.transition(id, "expired", "paid", {}, {}, { at: t0, flags: ["late"] });
    await sync.transition(id, "paid", "released", {}, {}, { at: t0 });

    const { send, calls } = endpoint(200);
    const run = deliver.newDeliveryRun();
    for (let batch = 1; batch <= 3; batch++) {
      expect((await deliver.deliverDue(t0, { send, run })).attempted).toBe(1);
    }
    const sent = calls.map(({ body }) => JSON.parse(body));
    expect(sent.map((e) => [e.data.sequence, e.type, e.data.flags])).toEqual([
      [1, "payment.expired", []],
      [2, "payment.paid", ["late"]],
      // `late` stays on every later event of the payment.
      [3, "payment.released", ["late"]],
    ]);
    const rows = await db.webhookEvent.findMany({ where: { paymentId: id } });
    expect(rows.map((r) => r.sequence).sort()).toEqual([1, 2, 3]);
  });

  it("does not hold a later event back while an earlier one waits for its retry", async () => {
    const pubkey = await merchant();
    const id = await payment(pubkey);
    const t0 = new Date();
    await sync.transition(id, "awaiting_payment", "paid", {}, {}, { at: t0 });
    await deliver.deliverDue(t0, { send: endpoint(500).send });
    await sync.transition(id, "paid", "disputed", {}, {}, { at: t0 });
    const { send, calls } = endpoint(200);
    await deliver.deliverDue(t0, { send });
    expect(calls.map(({ body }) => JSON.parse(body).data)).toMatchObject([
      { status: "disputed", sequence: 2 },
    ]);
  });
});

describe("runTick delivers after the sync", () => {
  it("expires a checkout and delivers its payment.expired event in the same run", async () => {
    const pubkey = await merchant();
    const id = await payment(pubkey, "created", { expiresAt: new Date(Date.now() - MINUTE) });
    const { send, calls } = endpoint(200);
    network.send = send;
    try {
      const report = await tick.runTick(new Date());
      expect(report.transitions).toHaveLength(1);
      expect(report.webhooks).toMatchObject({ attempted: 1, delivered: 1 });
    } finally {
      network.send = null;
    }
    expect(calls).toHaveLength(1);
    expect(JSON.parse(calls[0].body)).toMatchObject({
      type: "payment.expired",
      data: { paymentId: id, status: "expired" },
    });
  });
});

describe("listWebhookDeliveries", () => {
  it("lists the merchant's events newest first, paginated, with the last attempt", async () => {
    const pubkey = await merchant();
    const other = await merchant();
    const base = Date.now();
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const id = await payment(pubkey);
      await sync.transition(
        id,
        "awaiting_payment",
        "paid",
        {},
        {},
        {
          at: new Date(base + i * MINUTE),
        }
      );
      ids.push(id);
    }
    const foreign = await payment(other);
    await sync.transition(foreign, "awaiting_payment", "paid");
    await deliver.deliverDue(new Date(base + 2 * MINUTE), { send: endpoint(500).send });

    const page1 = await queries.listWebhookDeliveries(pubkey, { page: 1, pageSize: 2 });
    expect(page1.total).toBe(3);
    expect(page1.pageSize).toBe(2);
    expect(page1.data.map((e) => e.paymentId)).toEqual([ids[2], ids[1]]);
    expect(page1.data[0]).toMatchObject({
      type: "payment.paid",
      status: "pending",
      attempts: 1,
      lastHttpStatus: 500,
      lastError: null,
    });
    expect(page1.data[0]).not.toHaveProperty("payload");
    const page2 = await queries.listWebhookDeliveries(pubkey, { page: 2, pageSize: 2 });
    expect(page2.data.map((e) => e.paymentId)).toEqual([ids[0]]);
  });
});
