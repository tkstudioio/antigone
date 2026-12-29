import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { computePaymentRef } from "@/lib/contract/payment-ref";
import {
  ORDER,
  OPERATOR_INFO,
  accessOf,
  arkAddress,
  newOrder,
  newShop,
  registerBuyer,
  send,
  session,
  setUpGateway,
  type Key,
} from "@/test/shop-harness";
import { testKey } from "@/test/sign-request";

// What somebody can do who reads or writes the database but does not have the server's key
// (docs/superpowers/specs/2026-12-27-database-compromise-design.md).

vi.mock("@/lib/ark/operator", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ark/operator")>()),
  getOperatorInfo: vi.fn(async () => OPERATOR_INFO),
}));
vi.mock("next-auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next-auth")>()),
  getServerSession: vi.fn(async () => session.current),
}));

let db: typeof import("@/db").db;
let rawDb: typeof import("@/db").rawDb;

beforeAll(async () => {
  ({ db, rawDb } = await import("@/db"));
});
beforeEach(async () => {
  await rawDb.payment.deleteMany();
  await rawDb.setting.deleteMany();
  vi.spyOn(console, "error").mockImplementation(() => {});
  await setUpGateway();
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await rawDb.payment.deleteMany();
});

const get = async (path: string, headers: Record<string, string> = {}) => {
  const id = path.split("/")[3];
  const route = path.endsWith("/refund-offer")
    ? await import("@/app/api/pay/[id]/refund-offer/route")
    : await import("@/app/api/pay/[id]/route");
  const res = await route.GET(new Request(`http://localhost${path}`, { headers }), {
    params: Promise.resolve({ id }),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};

describe("B1: an API key repointed to another merchant", () => {
  it("stops working instead of taking payments for the attacker", async () => {
    const shop = await newShop();
    const thief = await newShop();
    const { createApiKey } = await import("@/lib/backend/mutations-api-keys");
    const { secret, id } = (await createApiKey(shop.pubkey, "shop"))!;
    const create = async () =>
      (await import("@/app/api/v1/payments/route")).POST(
        new Request("http://localhost/api/v1/payments", {
          method: "POST",
          headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
          body: JSON.stringify(ORDER),
        })
      );
    expect((await create()).status).toBe(201);
    await rawDb.apiKey.update({ where: { id }, data: { merchantPubkey: thief.pubkey } });
    expect((await create()).status).toBe(401);
  });
});

describe("B2: a dump reader asking the live gateway", () => {
  const PRIVATE = ["Two coffees", "Coffee", "order-42", "shop.example"];

  it("gets no order out of a payment id", async () => {
    const shop = await newShop();
    const payment = await newOrder(shop.pubkey);
    await registerBuyer(payment);
    const { nonce } = await db.payment.findUniqueOrThrow({ where: { id: payment.id } });
    const { status, body } = await get(`/api/pay/${payment.id}`);
    expect(status).toBe(200);
    const text = JSON.stringify(body);
    for (const secret of [...PRIVATE, nonce, "paymentRef", "body"]) {
      expect(text).not.toContain(secret);
    }
  });

  it("cannot confirm a guessed reference offline from the contract's paymentRef", async () => {
    const shop = await newShop();
    const payment = await newOrder(shop.pubkey);
    await registerBuyer(payment);
    const row = await rawDb.payment.findUniqueOrThrow({ where: { id: payment.id } });
    const { paymentRef } = JSON.parse(row.contractParams!) as { paymentRef: string };
    const guess = () =>
      computePaymentRef({
        merchantPk: row.merchantPubkey,
        paymentId: row.id,
        reference: "order-42",
        nonce: Uint8Array.from(Buffer.from(row.nonce, "hex")),
      });
    let confirmed = false;
    try {
      confirmed = guess() === paymentRef;
    } catch {
      // The stored nonce is no nonce any more.
    }
    expect(confirmed).toBe(false);
  });
});

describe("S2: a column that does not open never stops the money", () => {
  const paid = async (id: string) => {
    const { transition } = await import("@/lib/backend/mutations-sync");
    return transition(id, "awaiting_payment", "paid", {
      paidAt: new Date(),
      coinOutpoint: `${"ab".repeat(32)}:0`,
    });
  };
  const recorded = { status: "paid", coinOutpoint: `${"ab".repeat(32)}:0` };

  it("records the coin with a corrupt webhook URL, reference or items", async () => {
    const shop = await newShop();
    for (const corrupt of [
      (id: string) => rawDb.payment.update({ where: { id }, data: { reference: "enc:x" } }),
      (id: string) => rawDb.payment.update({ where: { id }, data: { items: "enc:x" } }),
      () =>
        rawDb.merchant.update({ where: { pubkey: shop.pubkey }, data: { webhookUrl: "enc:x" } }),
    ]) {
      const payment = await newOrder(shop.pubkey);
      await registerBuyer(payment);
      await corrupt(payment.id);
      expect(await paid(payment.id)).toBe(true);
      const row = await rawDb.payment.findUniqueOrThrow({ where: { id: payment.id } });
      expect(row).toMatchObject(recorded);
      expect(await rawDb.webhookEvent.count({ where: { paymentId: payment.id } })).toBe(1);
    }
    await rawDb.merchant.update({ where: { pubkey: shop.pubkey }, data: { webhookUrl: null } });
  });

  it("records the coin while the server runs with a wrong AT_REST_KEY", async () => {
    const shop = await newShop();
    const payment = await newOrder(shop.pubkey);
    await registerBuyer(payment);
    vi.stubEnv("AT_REST_KEY", Buffer.alloc(32, 99).toString("base64"));
    expect(await paid(payment.id)).toBe(true);
    vi.unstubAllEnvs();
    const row = await rawDb.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(row).toMatchObject(recorded);
  });
});

const readAs = async (key: Key, id: string, what: "read" | "refund-offer/read" = "read") =>
  send(
    what === "read"
      ? await import("@/app/api/pay/[id]/read/route")
      : await import("@/app/api/pay/[id]/refund-offer/read/route"),
    key,
    "POST",
    `/api/pay/${id}/${what}`,
    {},
    { id }
  );

const markPaid = async (id: string) => {
  const { transition } = await import("@/lib/backend/mutations-sync");
  return transition(id, "awaiting_payment", "paid", { paidAt: new Date() });
};

/** Runs the deliveries due now and returns the bodies that left. */
async function deliver(now = new Date()) {
  const { deliverDue } = await import("@/lib/webhooks/deliver");
  const sent: { url: string; body: string }[] = [];
  const report = await deliverDue(now, {
    send: async ({ url, body }) => {
      sent.push({ url, body });
      return { status: 200 } as never;
    },
  });
  return { report, sent };
}

describe("B1: more on API keys", () => {
  const authenticate = async (secret: string) =>
    (await import("@/lib/api-keys")).authenticateApiKey(`Bearer ${secret}`);

  it("a row written for a secret the writer knows is no key, whatever its hash", async () => {
    const shop = await newShop();
    const { generateApiKey } = await import("@/lib/api-keys");
    const { secret, prefix, hash } = generateApiKey(shop.pubkey);
    const { id } = await rawDb.apiKey.create({
      data: { merchantPubkey: shop.pubkey, name: "forged", prefix, hash },
    });
    expect(await authenticate(secret)).toBeNull();
    await rawDb.apiKey.delete({ where: { id } });
  });

  it("clearing revoked_at does not bring a key back", async () => {
    const shop = await newShop();
    const { createApiKey, revokeApiKey } = await import("@/lib/backend/mutations-api-keys");
    const { secret, id } = (await createApiKey(shop.pubkey, "shop"))!;
    expect(await authenticate(secret)).toMatchObject({ merchantPubkey: shop.pubkey });
    expect(await revokeApiKey(shop.pubkey, id)).toBe(true);
    await rawDb.apiKey.update({ where: { id }, data: { revokedAt: null } });
    expect(await authenticate(secret)).toBeNull();
  });

  it("the payment says which merchant it pays", async () => {
    const shop = await newShop();
    expect((await newOrder(shop.pubkey)).merchantPubkey).toBe(shop.pubkey);
  });
});

describe("B2: who reads the order", () => {
  it("the link's token opens it; a wrong or missing one gives the limited view", async () => {
    const shop = await newShop();
    const payment = await newOrder(shop.pubkey);
    const path = `/api/pay/${payment.id}`;
    const token = accessOf(payment.checkoutUrl);
    const full = await get(path, { "x-payment-access": token });
    expect(full.body).toMatchObject({ limited: false, accessToken: token, reference: "order-42" });
    const limited = {
      price: null,
      limited: true,
      id: payment.id,
      status: "created",
      amount: 100_000,
      expiresAt: payment.expiresAt,
      merchant: { displayName: "Acme" },
    };
    const other = accessOf((await newOrder(shop.pubkey)).checkoutUrl);
    for (const wrong of ["", "0".repeat(32), other, token.slice(1)]) {
      expect((await get(path, wrong ? { "x-payment-access": wrong } : {})).body).toEqual(limited);
    }
  });

  it("nobody becomes the buyer of a link knowing its id alone", async () => {
    const shop = await newShop();
    const { id } = await newOrder(shop.pubkey);
    const key = testKey();
    const res = await send(
      await import("@/app/api/pay/[id]/contract/route"),
      key,
      "POST",
      `/api/pay/${id}/contract`,
      { pubkey: key.pubkey, buyerRefundAddress: arkAddress() },
      { id }
    );
    expect(res.status).toBe(403);
    expect(await db.payment.findUniqueOrThrow({ where: { id } })).toMatchObject({
      status: "created",
      buyerPubkey: null,
    });
  });

  it("the buyer's key opens it without the link, and nobody else's", async () => {
    const shop = await newShop();
    const payment = await newOrder(shop.pubkey);
    const { id } = payment;
    const buyer = await registerBuyer(payment);
    const res = await readAs(buyer, id);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ limited: false, reference: "order-42" });
    expect((await readAs(testKey(), id)).status).toBe(401);

    // A writer puts its own key in the row.
    const thief = testKey();
    await rawDb.payment.update({ where: { id }, data: { buyerPubkey: thief.pubkey } });
    expect((await readAs(thief, id)).status).toBe(409);
    // The seal of a payment the thief really is the buyer of does not help.
    const own = await newOrder(shop.pubkey);
    const mine = await registerBuyer(own);
    const { buyerMac } = await rawDb.payment.findUniqueOrThrow({ where: { id: own.id } });
    await rawDb.payment.update({ where: { id }, data: { buyerPubkey: mine.pubkey, buyerMac } });
    expect((await readAs(mine, id)).status).toBe(409);
  });

  it("the refund offer needs the same", async () => {
    const shop = await newShop();
    const payment = await newOrder(shop.pubkey);
    const { id } = payment;
    const buyer = await registerBuyer(payment);
    const offer = { merchantShare: 5, psbt: "cHNidP8=", checkpoints: ["cHNidP8="] };
    await db.payment.update({
      where: { id },
      data: { status: "paid", merchantRefundOffer: JSON.stringify(offer) },
    });
    const path = `/api/pay/${id}/refund-offer`;
    expect((await get(path)).status).toBe(403);
    const token = accessOf(payment.checkoutUrl);
    expect((await get(path, { "x-payment-access": token })).body).toMatchObject(offer);
    expect(await (await readAs(buyer, id, "refund-offer/read")).json()).toMatchObject(offer);
    expect((await readAs(testKey(), id, "refund-offer/read")).status).toBe(401);
  });

  it("a link keeps working while its key is in the keyring", async () => {
    const shop = await newShop();
    const payment = await newOrder(shop.pubkey);
    const headers = { "x-payment-access": accessOf(payment.checkoutUrl) };
    const old = process.env.AT_REST_KEY!;
    vi.stubEnv("AT_REST_KEY", Buffer.alloc(32, 9).toString("base64"));
    vi.stubEnv("AT_REST_KEY_PREVIOUS", old);
    const { body } = await get(`/api/pay/${payment.id}`, headers);
    expect(body.limited).toBe(false);
    // The page keeps the new one.
    expect(body.accessToken).not.toBe(headers["x-payment-access"]);
  });
});

describe("S2 and S6: held webhook events", () => {
  const order = async (corrupt: (id: string) => Promise<unknown>) => {
    const shop = await newShop();
    const payment = await newOrder(shop.pubkey);
    await registerBuyer(payment);
    await corrupt(payment.id);
    expect(await markPaid(payment.id)).toBe(true);
    return payment.id;
  };
  const eventOf = (paymentId: string) =>
    rawDb.webhookEvent.findFirstOrThrow({ where: { paymentId } });

  it("a changed column: held and flagged, sent as of the change once it is repaired", async () => {
    let reference: string | null = null;
    const id = await order(async (paymentId) => {
      const where = { id: paymentId };
      reference = (await rawDb.payment.findUniqueOrThrow({ where })).reference;
      await rawDb.payment.update({ where, data: { reference: reference!.slice(0, -6) } });
    });
    const held = await eventOf(id);
    expect(held).toMatchObject({ payload: null, status: "pending", attempts: 0 });
    // What waits in the clear is nothing of the order.
    expect(held.facts).not.toMatch(/Coffee|order-42/);
    const now = new Date();
    expect(await deliver(now)).toMatchObject({ report: { held: 1, attempted: 0 }, sent: [] });
    expect((await db.payment.findUniqueOrThrow({ where: { id } })).flags).toBe("altered");

    const { runTick } = await import("@/lib/tick");
    expect((await runTick(new Date(), { syncBudgetMs: 0 })).unreadable).toBe(1);

    // Meanwhile the payment moves on: the event still says what happened then.
    await rawDb.payment.update({ where: { id }, data: { reference } });
    await db.payment.update({ where: { id }, data: { status: "released" } });
    const { report, sent } = await deliver(new Date(now.getTime() + 3_600_000));
    expect(report).toMatchObject({ delivered: 1, held: 0 });
    expect(JSON.parse(sent[0].body)).toMatchObject({
      id: held.id,
      type: "payment.paid",
      data: { paymentId: id, sequence: 1, status: "paid", reference: "order-42", amount: 100_000 },
    });
    const done = await eventOf(id);
    expect(done.facts).toBeNull();
    expect(done.payload).toMatch(/^enc:/);
  });

  it("a wrong key: held, not flagged, sent once the right one is back", async () => {
    const shop = await newShop();
    const payment = await newOrder(shop.pubkey);
    await registerBuyer(payment);
    const where = { id: payment.id };
    vi.stubEnv("AT_REST_KEY", Buffer.alloc(32, 99).toString("base64"));
    expect(await markPaid(payment.id)).toBe(true);
    const now = new Date();
    expect((await deliver(now)).sent).toEqual([]);
    vi.unstubAllEnvs();
    expect(await rawDb.payment.findUniqueOrThrow({ where })).toMatchObject({
      status: "paid",
      flags: null,
    });
    const { report } = await deliver(new Date(now.getTime() + 3_600_000));
    expect(report).toMatchObject({ delivered: 1 });
  });

  it("one held event does not keep the merchant's others from going out", async () => {
    const shop = await newShop();
    const [bad, good] = [await newOrder(shop.pubkey), await newOrder(shop.pubkey)];
    for (const payment of [bad, good]) await registerBuyer(payment);
    await rawDb.payment.update({ where: { id: bad.id }, data: { items: "enc:x" } });
    for (const { id } of [bad, good]) await markPaid(id);
    const { report, sent } = await deliver();
    expect(report).toMatchObject({ held: 1, delivered: 1 });
    expect(JSON.parse(sent[0].body).data.paymentId).toBe(good.id);
  });

  it("S6: a lowered amount gets no payment.paid, whatever else was rewritten with it", async () => {
    const id = await order((paymentId) =>
      rawDb.payment.update({ where: { id: paymentId }, data: { amount: 1_000 } })
    );
    expect(await deliver()).toMatchObject({ report: { held: 1 }, sent: [] });
    expect(await rawDb.payment.findUniqueOrThrow({ where: { id } })).toMatchObject({
      status: "paid",
      flags: "altered",
    });
  });
});

describe("S3: pointing a row at somebody else's data", () => {
  it("(i) another fee action, settings action or chat action is not handed out", async () => {
    const victim = await newShop("Victim");
    const thief = await newShop("Thief");
    const stolen = await db.merchant.findUniqueOrThrow({
      where: { pubkey: victim.pubkey },
      select: { webhookActionId: true, settingsActionId: true },
    });
    const { getMerchantSettings } = await import("@/lib/backend/query-merchant");
    await rawDb.merchant.update({
      where: { pubkey: thief.pubkey },
      data: { settingsActionId: stolen.webhookActionId!, webhookActionId: stolen.webhookActionId },
    });
    expect(await getMerchantSettings(thief.pubkey)).toMatchObject({
      settingsAction: null,
      webhookAction: null,
    });

    const own = await newOrder(victim.pubkey);
    await rawDb.payment.update({
      where: { id: own.id },
      data: { feeActionId: stolen.webhookActionId },
    });
    const token = accessOf(own.checkoutUrl);
    const answer = await get(`/api/pay/${own.id}`, { "x-payment-access": token });
    expect(answer.status).toBe(409);
    expect(JSON.stringify(answer.body)).not.toContain("hooks.example");

    const payment = await newOrder(victim.pubkey);
    const buyer = await registerBuyer(payment);
    const chat = await rawDb.chat.create({ data: { paymentId: payment.id } });
    await rawDb.message.create({
      data: {
        chatId: chat.id,
        senderPubkey: buyer.pubkey,
        prevHash: "00",
        signedActionId: stolen.webhookActionId!,
      },
    });
    const { readChat } = await import("@/lib/backend/query-chat");
    expect((await readChat(payment.id))!.messages.map((m) => m.action)).toEqual([null]);
  });

  it("(i) a signed action relabelled as another signer's or path's does not open", async () => {
    const shop = await newShop();
    const { webhookActionId: id } = await db.merchant.findUniqueOrThrow({
      where: { pubkey: shop.pubkey },
    });
    const where = { id: id! };
    const before = await rawDb.signedAction.findUniqueOrThrow({ where });
    for (const change of [{ path: "/api/merchant/settings" }, { pubkey: testKey().pubkey }]) {
      await rawDb.signedAction.update({ where, data: change });
      const row = await db.signedAction.findUniqueOrThrow({ where });
      expect(() => row.body).toThrow(/does not open/);
      await rawDb.signedAction.update({
        where,
        data: { path: before.path, pubkey: before.pubkey },
      });
    }
  });

  it("(ii) an event moved to the attacker's payment, or a payment moved to its shop, is not sent", async () => {
    const victim = await newShop("Victim", "https://victim.example/hook");
    const thief = await newShop("Thief", "https://thief.example/hook");
    const payment = await newOrder(victim.pubkey);
    const bait = await newOrder(thief.pubkey, { reference: "bait" });
    for (const p of [payment, bait]) await registerBuyer(p);
    await markPaid(payment.id);
    const where = { paymentId: payment.id };
    const { id } = await rawDb.webhookEvent.findFirstOrThrow({ where });
    await rawDb.webhookEvent.update({ where: { id }, data: { paymentId: bait.id } });
    expect((await deliver()).sent).toEqual([]);

    await rawDb.webhookEvent.update({
      where: { id },
      data: { paymentId: payment.id, nextAttemptAt: new Date() },
    });
    await rawDb.payment.update({
      where: { id: payment.id },
      data: { merchantPubkey: thief.pubkey },
    });
    expect((await deliver(new Date(Date.now() + 1_000))).sent).toEqual([]);
  });

  it("(iii) a payment moved to the attacker is marked in its list and wallet, not read", async () => {
    const victim = await newShop("Victim");
    const thief = await newShop("Thief");
    const { id } = await newOrder(victim.pubkey);
    const mine = await newOrder(thief.pubkey, { reference: "mine" });
    const txid = "cd".repeat(32);
    await rawDb.payment.update({
      where: { id },
      data: { merchantPubkey: thief.pubkey, txids: JSON.stringify([txid]) },
    });
    const { listMerchantPayments } = await import("@/lib/backend/query-payments");
    const list = await listMerchantPayments(thief.pubkey, { page: 1, status: "all", search: "" });
    const row = list.data.find((r) => r.id === id);
    expect(row).toMatchObject({ altered: true, reference: null, description: "[unreadable]" });
    expect(list.data.find((r) => r.id === mine.id)).toMatchObject({
      altered: false,
      reference: "mine",
    });
    const { lookupMerchantPaymentsByTxids } = await import("@/lib/backend/query-wallet");
    const [match] = await lookupMerchantPaymentsByTxids(thief.pubkey, [txid]);
    expect(match).toMatchObject({ altered: true, reference: null, description: "[unreadable]" });
  });
});

describe("S4: text that has no UTF-8 form", () => {
  it("a long list of emoji items gives a payment that still opens", async () => {
    const shop = await newShop();
    const items = Array.from({ length: 13 }, () => ({
      name: "☕" + "🍕".repeat(39),
      unitPrice: 10_000,
      quantity: 1,
    }));
    const { createPayment } = await import("@/lib/backend/mutations-payments");
    const { payment } = await createPayment(shop.pubkey, {
      ...ORDER,
      amount: 130_000,
      items,
      description: undefined,
    });
    const { body } = await get(`/api/pay/${payment.id}`, {
      "x-payment-access": accessOf(payment.checkoutUrl),
    });
    expect(body.description).toMatch(/🍕…$/);
  });

  it("a lone surrogate that gets past the validators is stored as it will be read", async () => {
    const shop = await newShop();
    const { checkoutUrl, id } = await newOrder(shop.pubkey, { reference: "a\uD83C" });
    const { status, body } = await get(`/api/pay/${id}`, {
      "x-payment-access": accessOf(checkoutUrl),
    });
    expect(status).toBe(200);
    expect(body.reference).toBe("a\uFFFD");
  });
});

describe("S5 and S7: one row that does not open", () => {
  it("does not take down the lists around it", async () => {
    const [good, bad] = [await newShop("Good"), await newShop("Bad")];
    const payment = await newOrder(bad.pubkey);
    const other = await newOrder(good.pubkey);
    await db.payment.updateMany({ data: { status: "disputed" } });
    await rawDb.merchant.update({ where: { pubkey: bad.pubkey }, data: { displayName: "enc:x" } });
    await rawDb.payment.update({ where: { id: payment.id }, data: { disputeReason: "enc:x" } });

    const admin = await import("@/lib/backend/query-admin-disputes");
    const names = (await admin.listAdminDisputes(1)).data.map((d) => d.merchantName).sort();
    expect(names).toEqual(["Good", "[unreadable]"]);
    expect(await admin.getAdminDispute(payment.id)).toMatchObject({
      disputeReason: "[unreadable]",
    });
    const { listAdminMerchants } = await import("@/lib/backend/query-admin-merchants");
    const shops = (await listAdminMerchants(1)).data.map((m) => m.displayName);
    expect(shops).toContain("[unreadable]");
    expect(shops).toContain("Good");
    const limited = await get(`/api/pay/${payment.id}`);
    expect(limited).toMatchObject({ status: 200, body: { merchant: { displayName: "" } } });

    // One unreadable settings action among the evidence of every payment.
    const action = await db.signedAction.create({
      data: {
        pubkey: good.pubkey,
        method: "PUT",
        path: "/api/merchant/settings",
        ts: BigInt(1),
        nonce: crypto.randomUUID(),
        bodySha256: "00",
        body: "{}",
        signature: "00",
      },
    });
    await rawDb.signedAction.update({ where: { id: action.id }, data: { body: "enc:x" } });
    const { getMerchantPaymentDetail } = await import("@/lib/backend/query-payments");
    const detail = await getMerchantPaymentDetail(good.pubkey, other.id);
    expect(detail!.payoutActions.length).toBe(1);
    await rawDb.signedAction.delete({ where: { id: action.id } });
  });

  it("does not keep its owner from signing in", async () => {
    const shop = await newShop();
    await rawDb.account.update({ where: { pubkey: shop.pubkey }, data: { username: "enc:x" } });
    const nonce = "n".repeat(32);
    await db.challenge.create({
      data: { nonce, pubkey: shop.pubkey, expiry: new Date(Date.now() + 60_000) },
    });
    const { loginChallengeMessage } = await import("@/lib/auth/signed-envelope");
    const { currentAudience } = await import("@/lib/auth/audience");
    const { signMessage } = await import("@/lib/auth/signature");
    const { authOptions } = await import("@/lib/auth-options");
    const provider = authOptions.providers[0] as unknown as {
      options: { authorize: (c: object) => Promise<unknown> };
    };
    const signature = signMessage(
      loginChallengeMessage(currentAudience(), nonce, shop.pubkey),
      shop.privateKey
    );
    expect(
      await provider.options.authorize({ pubkey: shop.pubkey, nonce, signature })
    ).toMatchObject({ pubkey: shop.pubkey, username: "" });
  });

  it("S7: a changed encrypted term is a changed payment (409), not a server error", async () => {
    const shop = await newShop();
    for (const field of ["description", "items", "reference", "successUrl", "nonce"] as const) {
      const payment = await newOrder(shop.pubkey);
      const where = { id: payment.id };
      const stored = (await rawDb.payment.findUniqueOrThrow({ where }))[field]!;
      await rawDb.payment.update({ where, data: { [field]: stored.slice(0, -6) } });
      const headers = { "x-payment-access": accessOf(payment.checkoutUrl) };
      expect((await get(`/api/pay/${payment.id}`, headers)).status, field).toBe(409);
      const { getPaymentForMerchant } = await import("@/lib/backend/query-payments");
      await expect(getPaymentForMerchant(shop.pubkey, payment.id)).rejects.toThrow(/was changed/);
    }
  });
});

describe("N2: while plaintext is accepted", () => {
  it("a row with encrypted terms and no seal is refused, by the readers and by the script", async () => {
    const shop = await newShop();
    const { id, checkoutUrl } = await newOrder(shop.pubkey);
    vi.stubEnv("AT_REST_ALLOW_PLAINTEXT", "true");
    await rawDb.payment.update({ where: { id }, data: { termsMac: null, amount: 1 } });
    const headers = { "x-payment-access": accessOf(checkoutUrl) };
    expect((await get(`/api/pay/${id}`, headers)).status).toBe(409);
    const { resealColumns } = await import("@/lib/crypto/reencrypt");
    const reports = await resealColumns(rawDb, { apply: true, adoptPlaintext: true });
    expect(reports.find((r) => r.table === "payment")).toMatchObject({
      altered: [id],
      adopted: [],
    });
  });
});

describe("N4: payments that cannot be expired", () => {
  it("do not use up the turn of the others", async () => {
    const shop = await newShop();
    const past = (minutes: number) => ({ expiresAt: new Date(Date.now() - minutes * 60_000) });
    const [stuck, waiting] = [await newOrder(shop.pubkey), await newOrder(shop.pubkey)];
    await db.payment.update({ where: { id: stuck.id }, data: past(60) });
    await db.payment.update({ where: { id: waiting.id }, data: past(5) });
    await rawDb.$executeRawUnsafe(`CREATE FUNCTION refuse_expiry() RETURNS trigger AS $$
      BEGIN IF NEW.id = '${stuck.id}' THEN RAISE EXCEPTION 'stuck'; END IF; RETURN NEW; END
      $$ LANGUAGE plpgsql`);
    await rawDb.$executeRawUnsafe(
      `CREATE TRIGGER refuse_expiry BEFORE UPDATE ON payment FOR EACH ROW EXECUTE FUNCTION refuse_expiry()`
    );
    try {
      const { expireStale } = await import("@/lib/tick");
      const won = await expireStale(new Date(), { deadline: Date.now() + 10_000, limit: 1 });
      expect(won.map((t) => t.paymentId)).toEqual([waiting.id]);
    } finally {
      await rawDb.$executeRawUnsafe(`DROP TRIGGER refuse_expiry ON payment`);
      await rawDb.$executeRawUnsafe(`DROP FUNCTION refuse_expiry()`);
    }
  });
});
