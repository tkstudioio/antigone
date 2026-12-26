import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readContractArtifacts } from "@/lib/contract/artifacts";
import { deriveContract } from "@/lib/contract/derive";
import { OPERATOR, PAYMENT_PARAMS } from "@/lib/contract/fixtures";
import { testKey } from "@/test/sign-request";

// The indexer reports no coins: the tick only expires checkouts here.
vi.mock("@/lib/ark/indexer", () => ({
  getIndexer: () => ({
    getVtxos: async () => ({ vtxos: [] }),
    getVirtualTxs: async () => ({ txs: [] }),
  }),
}));

type Db = typeof import("@/db").db;
let db: Db;
let sync: typeof import("@/lib/backend/mutations-sync");
let tick: typeof import("@/lib/tick");
let deliver: typeof import("./deliver");
let sign: typeof import("./sign");
let outbox: typeof import("./events");
let queries: typeof import("@/lib/backend/query-webhooks");
let symmetric: typeof import("@/lib/crypto/symmetric");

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
  symmetric = await import("@/lib/crypto/symmetric");
});

beforeEach(async () => {
  await db.payment.deleteMany();
  // Failed attempts are logged (event id, attempt, status): keep the test output clean.
  vi.spyOn(console, "warn").mockImplementation(() => {});
  return () => vi.restoreAllMocks();
});

async function merchant(webhookUrl: string | null = URL_OK) {
  const { pubkey } = testKey();
  await db.account.create({ data: { pubkey, username: "merchant" } });
  const action = await db.signedAction.create({
    data: {
      pubkey,
      method: "PUT",
      path: "/api/merchant/settings",
      ts: BigInt(Date.now()),
      nonce: crypto.randomUUID(),
      bodySha256: "00",
      body: "{}",
      signature: "00",
    },
  });
  await db.merchant.create({
    data: {
      pubkey,
      displayName: "Shop",
      payoutAddress: "tark1x",
      settingsActionId: action.id,
      webhookUrl,
      webhookSecretEnc: webhookUrl
        ? symmetric.encryptString(SECRET, symmetric.webhookSecretContext(pubkey))
        : null,
    },
  });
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

type Call = { url: string; init: RequestInit };
function endpoint(status: number | (() => Promise<Response>)) {
  const calls: Call[] = [];
  const fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    if (typeof status !== "number") return status();
    return new Response(status === 204 ? null : "ignored", { status });
  }) as unknown as typeof globalThis.fetch;
  return { fetch, calls };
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
    const { fetch, calls } = endpoint(204);
    const report = await deliver.deliverDue(t0, { fetch });
    expect(report).toMatchObject({ attempted: 1, delivered: 1 });
    expect(calls).toHaveLength(1);
    const [{ url, init }] = calls;
    expect(url).toBe(URL_OK);
    expect(init.method).toBe("POST");
    expect(init.redirect).toBe("manual");
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(init.body).toBe(event.payload);
    const headers = new Headers(init.headers);
    expect(headers.get("content-type")).toBe("application/json");
    const header = headers.get("x-gateway-signature")!;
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
    expect((await deliver.deliverDue(t0, { fetch })).attempted).toBe(0);
  });

  it("records a 500 as attempt 1 and retries 1m later", async () => {
    const t0 = new Date();
    const { event } = await pendingEvent(t0);
    const { fetch } = endpoint(500);
    await deliver.deliverDue(t0, { fetch });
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
    expect((await deliver.deliverDue(new Date(next.getTime() - 1), { fetch })).attempted).toBe(0);
  });

  it("retries after 1m, 5m, 30m, 2h, 12h with the same event, then fails", async () => {
    const t0 = new Date();
    const { event } = await pendingEvent(t0);
    const { fetch, calls } = endpoint(500);
    const delays = [MINUTE, 5 * MINUTE, 30 * MINUTE, 2 * HOUR, 12 * HOUR];
    let now = t0;
    for (let attempt = 1; attempt <= 6; attempt++) {
      expect((await deliver.deliverDue(now, { fetch })).attempted).toBe(1);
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
    for (const { init } of calls) {
      expect(init.body).toBe(event.payload);
      expect(JSON.parse(init.body as string).id).toBe(event.id);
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
      (await deliver.deliverDue(new Date(now.getTime() + 24 * HOUR), { fetch })).attempted
    ).toBe(0);
  });

  it("does not follow redirects, records timeouts and network errors", async () => {
    const t0 = new Date();
    const redirect = await pendingEvent(t0);
    await deliver.deliverDue(t0, {
      fetch: endpoint(
        async () =>
          new Response(null, { status: 302, headers: { location: "https://evil.example/" } })
      ).fetch,
    });
    expect(
      await db.webhookDelivery.findFirstOrThrow({ where: { eventId: redirect.event.id } })
    ).toMatchObject({ status: "retrying", httpStatus: 302, error: "Redirect not followed" });

    const timeout = await pendingEvent(t0);
    await deliver.deliverDue(t0, {
      fetch: endpoint(async () => {
        throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
      }).fetch,
    });
    expect(
      await db.webhookDelivery.findFirstOrThrow({ where: { eventId: timeout.event.id } })
    ).toMatchObject({ status: "retrying", httpStatus: null, error: "Timed out after 10 s" });

    const down = await pendingEvent(t0);
    await deliver.deliverDue(t0, {
      fetch: endpoint(async () => {
        throw new TypeError("fetch failed");
      }).fetch,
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
    const { fetch, calls } = endpoint(200);
    const [a, b] = await Promise.all([
      deliver.deliverDue(t0, { fetch }),
      deliver.deliverDue(t0, { fetch }),
    ]);
    expect(a.attempted + b.attempted).toBe(2);
    expect(calls).toHaveLength(2);
    expect(new Set(calls.map((c) => JSON.parse(c.init.body as string).id)).size).toBe(2);
  });

  it("makes a claimed-but-abandoned attempt due again once the claim lapses", async () => {
    const t0 = new Date();
    const { event } = await pendingEvent(t0);
    // A run claims attempt 1 and dies before sending or recording it.
    expect(await deliver.claimAttempt(event, t0)).toMatchObject({ attempt: 1 });
    const { fetch, calls } = endpoint(200);
    const lapse = t0.getTime() + deliver.CLAIM_LEASE_MS;
    expect((await deliver.deliverDue(new Date(lapse - 1), { fetch })).attempted).toBe(0);
    expect(calls).toEqual([]);

    const report = await deliver.deliverDue(new Date(lapse), { fetch });
    expect(report).toMatchObject({ attempted: 1, delivered: 1 });
    expect(calls).toHaveLength(1);
    expect(calls[0].init.body).toBe(event.payload);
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
    const { fetch, calls } = endpoint(200);
    const report = await deliver.deliverDue(new Date(t0.getTime() + deliver.CLAIM_LEASE_MS), {
      fetch,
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
    await db.merchant.update({ where: { pubkey }, data: { webhookUrl: null } });
    const { fetch, calls } = endpoint(200);
    const report = await deliver.deliverDue(t0, { fetch });
    expect(report).toMatchObject({ attempted: 0, noEndpoint: 1 });
    expect(calls).toEqual([]);
    expect(await db.webhookEvent.findUniqueOrThrow({ where: { id: event.id } })).toMatchObject({
      status: "no_endpoint",
      nextAttemptAt: null,
    });
    expect(await db.webhookDelivery.count({ where: { eventId: event.id } })).toBe(0);
  });

  it("refuses a URL that is not https (http only for localhost outside production)", () => {
    expect(deliver.isDeliverableUrl("https://shop.example/x", true)).toBe(true);
    expect(deliver.isDeliverableUrl("http://shop.example/x", false)).toBe(false);
    expect(deliver.isDeliverableUrl("http://localhost:4000/x", false)).toBe(true);
    expect(deliver.isDeliverableUrl("http://127.0.0.1:4000/x", false)).toBe(true);
    expect(deliver.isDeliverableUrl("http://localhost:4000/x", true)).toBe(false);
    expect(deliver.isDeliverableUrl("ftp://shop.example/x", false)).toBe(false);
    expect(deliver.isDeliverableUrl("not a url", false)).toBe(false);
  });
});

describe("runTick delivers after the sync", () => {
  it("expires a checkout and delivers its payment.expired event in the same run", async () => {
    const pubkey = await merchant();
    const id = await payment(pubkey, "created", { expiresAt: new Date(Date.now() - MINUTE) });
    const { fetch, calls } = endpoint(200);
    vi.stubGlobal("fetch", fetch);
    try {
      const report = await tick.runTick(new Date());
      expect(report.transitions).toHaveLength(1);
      expect(report.webhooks).toMatchObject({ attempted: 1, delivered: 1 });
    } finally {
      vi.unstubAllGlobals();
    }
    expect(calls).toHaveLength(1);
    expect(JSON.parse(calls[0].init.body as string)).toMatchObject({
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
    await deliver.deliverDue(new Date(base + 2 * MINUTE), { fetch: endpoint(500).fetch });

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
