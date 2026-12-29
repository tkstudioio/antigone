import { readFileSync } from "node:fs";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { isLinkOf, requestedTerms } from "@/lib/link-pin";
import { CONTRACT_VERSIONS, CURRENT_VERSION } from "@/lib/contract/versions";
import { testKey } from "@/test/sign-request";
import type { MerchantPaymentsQuery } from "@/validators/payments";

// The operator is the only network boundary: dust comes from it. The fee config is verified
// against a signed admin action elsewhere (settings.db.test.ts); here it is a fixed value.
const DUST = 330;
// The id of a real signed fee action row (the FK target), set in beforeAll.
const feeAction = vi.hoisted(() => ({ id: 0 }));
vi.mock("@/lib/ark/operator", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ark/operator")>()),
  getOperatorInfo: vi.fn(async () => ({ dust: DUST })),
}));
vi.mock("@/lib/backend/query-settings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/backend/query-settings")>()),
  getFeeConfig: vi.fn(async () => ({
    feeBps: 250,
    feeAddress: "tark1fee",
    feeScript: "5120" + "ab".repeat(32),
    feeAddressActionId: feeAction.id,
  })),
}));

type Db = typeof import("@/db").db;
let db: Db;
let mutations: typeof import("@/lib/backend/mutations-payments");
let queries: typeof import("@/lib/backend/query-payments");
let settings: typeof import("@/lib/backend/query-settings");

const INPUT = {
  amount: 100_000,
  reference: "order-42",
  description: "Two coffees",
  metadata: { sku: "coffee", table: "7" },
  successUrl: "https://shop.example/ok",
  cancelUrl: "https://shop.example/cancel",
};

beforeAll(async () => {
  ({ db } = await import("@/db"));
  mutations = await import("@/lib/backend/mutations-payments");
  queries = await import("@/lib/backend/query-payments");
  settings = await import("@/lib/backend/query-settings");
  const row = await db.signedAction.create({
    data: {
      pubkey: testKey().pubkey,
      method: "PUT",
      path: "/api/admin/settings",
      ts: BigInt(Date.now()),
      nonce: crypto.randomUUID(),
      bodySha256: "00",
      body: "{}",
      signature: "00",
    },
  });
  feeAction.id = row.id;
});

beforeEach(async () => {
  await db.payment.deleteMany();
});

/** A merchant with settings (the only precondition to take payments). */
async function merchant(withSettings = true) {
  const { pubkey } = testKey();
  await db.account.create({ data: { pubkey, username: "merchant" } });
  if (withSettings) {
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
        payoutAddress: "tark1payout",
        settingsActionId: action.id,
      },
    });
  }
  return pubkey;
}

describe("createPayment", () => {
  it("freezes the fee and fee rate, sets the expiry and stores a created payment", async () => {
    const pubkey = await merchant();
    const before = Date.now();
    const { payment, created } = await mutations.createPayment(pubkey, INPUT);

    expect(created).toBe(true);
    expect(payment).toMatchObject({
      reference: "order-42",
      status: "created",
      amount: 100_000,
      fee: 2500, // ceil(100000 x 250 / 10000)
      contractAddress: null,
      paidAt: null,
      paidAmount: null,
      settledAt: null,
      txids: [],
    });
    expect(payment.id).toMatch(/^pay_[0-9a-f]{32}$/);
    const { appUrl } = await import("@/lib/config");
    // The link of exactly this order, for this merchant's key.
    expect(payment.checkoutUrl.startsWith(`${appUrl()}/pay/${payment.id}#c=`)).toBe(true);
    const order = requestedTerms(payment.id, pubkey, INPUT);
    expect(isLinkOf(payment.checkoutUrl, appUrl(), order)).toBe(true);
    expect(isLinkOf(payment.checkoutUrl, appUrl(), { ...order, amount: 1 })).toBe(false);
    const ttl = new Date(payment.expiresAt).getTime() - before;
    expect(ttl).toBeGreaterThan(29 * 60_000);
    expect(ttl).toBeLessThan(31 * 60_000);

    const row = await db.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(row.feeBps).toBe(250);
    // The signed fee settings in force are frozen with the fee (the checkout serves them).
    expect(row.feeActionId).toBe(feeAction.id);
    expect(row.nonce).toMatch(/^[0-9a-f]{64}$/);
    expect(row.metadata).toBe(JSON.stringify({ sku: "coffee", table: "7" }));
    expect(row.contractParams).toBeNull();
    expect(row.idempotencyKey).toBeNull();
  });

  const lifetime = (expiresAt: string, before: number) =>
    Math.round((new Date(expiresAt).getTime() - before) / 60_000);

  it("uses the requested link lifetime", async () => {
    const pubkey = await merchant();
    const before = Date.now();
    const { payment } = await mutations.createPayment(pubkey, { ...INPUT, linkTtlMinutes: 1440 });
    expect(lifetime(payment.expiresAt, before)).toBe(1440);
  });

  it("falls back to the merchant's default link lifetime, then the gateway's", async () => {
    const pubkey = await merchant();
    await db.merchant.update({ where: { pubkey }, data: { defaultLinkTtlMinutes: 60 } });
    const before = Date.now();
    const { payment } = await mutations.createPayment(pubkey, INPUT);
    expect(lifetime(payment.expiresAt, before)).toBe(60);

    await db.merchant.update({ where: { pubkey }, data: { defaultLinkTtlMinutes: null } });
    const { payment: other } = await mutations.createPayment(pubkey, INPUT);
    expect(lifetime(other.expiresAt, before)).toBe(30);
  });

  it("stores the items, summarizes them as the description and returns them", async () => {
    const pubkey = await merchant();
    const items = [
      { name: "Coffee", unitPrice: 40_000, quantity: 2 },
      { name: "Croissant", unitPrice: 20_000, quantity: 1 },
    ];
    const { payment } = await mutations.createPayment(pubkey, { amount: 100_000, items });
    expect(payment.items).toEqual(items);
    expect(payment.refundedItems).toEqual([]);
    const row = await db.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(row.description).toBe("2× Coffee, Croissant");
    expect(JSON.parse(row.items!)).toEqual(items);

    const { payment: named } = await mutations.createPayment(pubkey, {
      amount: 100_000,
      description: "Breakfast",
      items,
    });
    expect((await db.payment.findUniqueOrThrow({ where: { id: named.id } })).description).toBe(
      "Breakfast"
    );
    const { payment: plain } = await mutations.createPayment(pubkey, INPUT);
    expect(plain.items).toEqual([]);
  });

  it("stores no return URLs for a dashboard payment", async () => {
    const pubkey = await merchant();
    const { payment } = await mutations.createPayment(pubkey, {
      amount: 100_000,
      description: "At the counter",
    });
    const row = await db.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(row.successUrl).toBeNull();
    expect(row.cancelUrl).toBeNull();
  });

  it("falls back to the merchant's default return URLs; null means none", async () => {
    const pubkey = await merchant();
    await db.merchant.update({
      where: { pubkey },
      data: {
        defaultSuccessUrl: "https://shop.example/default-ok",
        defaultCancelUrl: "https://shop.example/default-no",
      },
    });
    const urls = async (input: Parameters<typeof mutations.createPayment>[1]) => {
      const { payment } = await mutations.createPayment(pubkey, input);
      const row = await db.payment.findUniqueOrThrow({ where: { id: payment.id } });
      return [row.successUrl, row.cancelUrl];
    };
    const counter = { amount: 100_000, description: "At the counter" };
    expect(await urls(counter)).toEqual([
      "https://shop.example/default-ok",
      "https://shop.example/default-no",
    ]);
    expect(await urls({ ...counter, successUrl: null, cancelUrl: null })).toEqual([null, null]);
    expect(await urls(INPUT)).toEqual([INPUT.successUrl, INPUT.cancelUrl]);
  });

  it("uses the dust as the fee floor", async () => {
    const pubkey = await merchant();
    const { payment } = await mutations.createPayment(pubkey, { ...INPUT, amount: 10_000 });
    expect(payment.fee).toBe(DUST); // ceil(10000 x 2.5 %) = 250 < dust
  });

  it("stores both artifacts verbatim: the compiler's file text", async () => {
    const pubkey = await merchant();
    const { payment } = await mutations.createPayment(pubkey, INPUT);
    const row = await db.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(row.artifact).toBe(readFileSync("contracts/payment.artifact.json", "utf8"));
    expect(row.disputedArtifact).toBe(
      readFileSync("contracts/payment_disputed.artifact.json", "utf8")
    );
    // New payments pin the current contract version, which the detail reports as a label.
    expect((await queries.getMerchantPaymentDetail(pubkey, payment.id))!.contractVersion).toBe(
      CURRENT_VERSION.id
    );
  });

  it("refuses a merchant without settings", async () => {
    const pubkey = await merchant(false);
    await expect(mutations.createPayment(pubkey, INPUT)).rejects.toBeInstanceOf(
      mutations.MerchantNotReadyError
    );
    expect(await db.payment.count()).toBe(0);
  });

  it("refuses an amount below dust after the fee, naming the minimum", async () => {
    const pubkey = await merchant();
    const error = await mutations
      .createPayment(pubkey, { ...INPUT, amount: 500 })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(mutations.PaymentAmountTooSmallError);
    expect((error as InstanceType<typeof mutations.PaymentAmountTooSmallError>).minimum).toBe(
      (await import("@/lib/contract/fee")).minimumPayableAmount(250, DUST)
    );
    expect(await db.payment.count()).toBe(0);
  });

  it("refuses the amount the contract would reject once renewals are budgeted", async () => {
    const pubkey = await merchant();
    // fee = 330 (dust floor), net = 330 = dust: fine for assertPayable, not for the contract.
    await expect(mutations.createPayment(pubkey, { ...INPUT, amount: 660 })).rejects.toBeInstanceOf(
      mutations.PaymentAmountTooSmallError
    );
    const { minimumPayableAmount } = await import("@/lib/contract/fee");
    const ok = await mutations.createPayment(pubkey, {
      ...INPUT,
      amount: minimumPayableAmount(250, DUST),
    });
    expect(ok.created).toBe(true);
  });

  it("propagates a gateway that is not configured", async () => {
    const pubkey = await merchant();
    vi.mocked(settings.getFeeConfig).mockRejectedValueOnce(
      new settings.GatewayNotConfiguredError("no fee settings saved")
    );
    await expect(mutations.createPayment(pubkey, INPUT)).rejects.toBeInstanceOf(
      settings.GatewayNotConfiguredError
    );
  });
});

describe("createMerchantPayment (dashboard)", () => {
  it("creates a payment without return URLs", async () => {
    const pubkey = await merchant();
    const { payment } = await mutations.createMerchantPayment(pubkey, {
      amount: 100_000,
      description: "At the counter",
      linkTtlMinutes: 10,
    });
    expect(payment.status).toBe("created");
  });

  it("refuses a suspended merchant", async () => {
    const pubkey = await merchant();
    await db.merchant.update({ where: { pubkey }, data: { suspendedAt: new Date() } });
    await expect(
      mutations.createMerchantPayment(pubkey, { amount: 100_000, description: "x" })
    ).rejects.toBeInstanceOf(mutations.MerchantSuspendedError);
    expect(await db.payment.count()).toBe(0);
  });
});

describe("cancelPayment", () => {
  it("expires a created payment and writes one payment.expired event", async () => {
    const pubkey = await merchant();
    const { payment } = await mutations.createPayment(pubkey, INPUT);
    expect(await mutations.cancelPayment(pubkey, payment.id)).toBe("cancelled");
    const row = await db.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(row.status).toBe("expired");
    const events = await db.webhookEvent.findMany({ where: { paymentId: payment.id } });
    expect(events.map((e) => e.type)).toEqual(["payment.expired"]);
    // A second cancel changes nothing.
    expect(await mutations.cancelPayment(pubkey, payment.id)).toBe("not-cancellable");
  });

  it("refuses a payment the buyer already started, and another merchant's", async () => {
    const pubkey = await merchant();
    const { payment } = await mutations.createPayment(pubkey, INPUT);
    await db.payment.update({ where: { id: payment.id }, data: { status: "awaiting_payment" } });
    expect(await mutations.cancelPayment(pubkey, payment.id)).toBe("not-cancellable");
    expect(await mutations.cancelPayment(await merchant(), payment.id)).toBe("not-found");
    expect(await mutations.cancelPayment(pubkey, "pay_unknown")).toBe("not-found");
  });
});

describe("idempotency", () => {
  it("same key and same body return the same payment, with no second row", async () => {
    const pubkey = await merchant();
    const first = await mutations.createPayment(pubkey, INPUT, "key-1");
    // Key order of the body must not matter: the hash is canonical.
    const reordered = Object.fromEntries(Object.entries(INPUT).reverse()) as typeof INPUT;
    const second = await mutations.createPayment(pubkey, reordered, "key-1");

    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(second.payment).toEqual(first.payment);
    expect(await db.payment.count()).toBe(1);
    const row = await db.payment.findUniqueOrThrow({ where: { id: first.payment.id } });
    expect(row.requestHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("same key and a different body is refused", async () => {
    const pubkey = await merchant();
    await mutations.createPayment(pubkey, INPUT, "key-1");
    await expect(
      mutations.createPayment(pubkey, { ...INPUT, amount: 200_000 }, "key-1")
    ).rejects.toBeInstanceOf(mutations.IdempotencyConflictError);
    expect(await db.payment.count()).toBe(1);
  });

  it("keys are per merchant", async () => {
    const a = await merchant();
    const b = await merchant();
    const first = await mutations.createPayment(a, INPUT, "key-1");
    const second = await mutations.createPayment(b, INPUT, "key-1");
    expect(second.created).toBe(true);
    expect(second.payment.id).not.toBe(first.payment.id);
  });

  it("without a key every call creates a payment", async () => {
    const pubkey = await merchant();
    await mutations.createPayment(pubkey, INPUT);
    await mutations.createPayment(pubkey, INPUT);
    expect(await db.payment.count()).toBe(2);
  });

  it("concurrent calls with one key create exactly one payment", async () => {
    const pubkey = await merchant();
    const results = await Promise.all(
      Array.from({ length: 8 }, () => mutations.createPayment(pubkey, INPUT, "race"))
    );
    expect(await db.payment.count()).toBe(1);
    expect(results.filter((r) => r.created)).toHaveLength(1);
    expect(new Set(results.map((r) => r.payment.id)).size).toBe(1);
  });

  it("concurrent calls with one key and different bodies: one wins, the rest conflict", async () => {
    const pubkey = await merchant();
    const results = await Promise.allSettled(
      [100_000, 110_000, 120_000, 130_000].map((amount) =>
        mutations.createPayment(pubkey, { ...INPUT, amount }, "race2")
      )
    );
    expect(await db.payment.count()).toBe(1);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    for (const r of results) {
      if (r.status === "rejected") {
        expect(r.reason).toBeInstanceOf(mutations.IdempotencyConflictError);
      }
    }
  });
});

describe("getPaymentForMerchant", () => {
  it("returns the payment to its merchant and null to anyone else", async () => {
    const owner = await merchant();
    const other = await merchant();
    const { payment } = await mutations.createPayment(owner, INPUT);
    expect(await queries.getPaymentForMerchant(owner, payment.id)).toEqual(payment);
    expect(await queries.getPaymentForMerchant(other, payment.id)).toBeNull();
    expect(await queries.getPaymentForMerchant(owner, "pay_" + "0".repeat(32))).toBeNull();
  });
});

describe("listMerchantPayments", () => {
  const all: MerchantPaymentsQuery = { page: 1, status: "all", search: "" };

  it("lists only the merchant's payments, newest first, paginated", async () => {
    const owner = await merchant();
    const other = await merchant();
    const ids: string[] = [];
    for (const reference of ["a", "b", "c"]) {
      ids.push((await mutations.createPayment(owner, { ...INPUT, reference })).payment.id);
    }
    await mutations.createPayment(other, INPUT);
    const page1 = await queries.listMerchantPayments(owner, all, 2);
    expect(page1.total).toBe(3);
    expect(page1.pageSize).toBe(2);
    expect(page1.data.map((r) => r.id)).toEqual([ids[2], ids[1]]);
    const page2 = await queries.listMerchantPayments(owner, { ...all, page: 2 }, 2);
    expect(page2.data.map((r) => r.id)).toEqual([ids[0]]);
    expect(page2.data[0]).toMatchObject({
      reference: "a",
      status: "created",
      description: INPUT.description,
      buyerRelease: false,
    });
  });

  it("filters by status and searches part of the id or the whole reference", async () => {
    const owner = await merchant();
    const { payment: tea } = await mutations.createPayment(owner, {
      ...INPUT,
      reference: "ORDER-tea",
      description: "Green tea",
    });
    const { payment: coffee } = await mutations.createPayment(owner, { ...INPUT, reference: "x" });
    await db.payment.update({ where: { id: coffee.id }, data: { status: "paid" } });

    const ids = async (q: Partial<typeof all>) =>
      (await queries.listMerchantPayments(owner, { ...all, ...q })).data.map((r) => r.id);
    expect(await ids({ status: "paid" })).toEqual([coffee.id]);
    expect(await ids({ search: "order-TEA" })).toEqual([tea.id]);
    expect(await ids({ search: "order-TEA", status: "paid" })).toEqual([]);
    // Encrypted in the database: neither a part of a reference nor a description can be searched.
    expect(await ids({ search: "order-" })).toEqual([]);
    expect(await ids({ search: "green" })).toEqual([]);
    // The same reference of another merchant stays its own.
    const { payment: foreign } = await mutations.createPayment(await merchant(), {
      ...INPUT,
      reference: "ORDER-tea",
    });
    expect(await ids({ search: "order-tea" })).not.toContain(foreign.id);
    expect(await ids({ search: coffee.id.slice(4, 14) })).toEqual([coffee.id]);
  });

  it("says which extra payments are still there, as their flag is never cleared", async () => {
    const owner = await merchant();
    const { payment } = await mutations.createPayment(owner, INPUT);
    const listed = async () => (await queries.listMerchantPayments(owner, all)).data[0];
    const extra = { outpoint: `${"ee".repeat(32)}:0`, value: 100_000 };
    await db.payment.update({
      where: { id: payment.id },
      data: { flags: "extra_coin", extraCoins: JSON.stringify([extra]) },
    });
    expect(await listed()).toMatchObject({ flags: ["extra_coin"], extraCoins: [extra] });
    await db.payment.update({ where: { id: payment.id }, data: { extraCoins: null } });
    expect(await listed()).toMatchObject({ flags: ["extra_coin"], extraCoins: [] });
    // Unreadable is not "none", and takes no other row down.
    for (const extraCoins of ["{", '"x"']) {
      await db.payment.update({ where: { id: payment.id }, data: { extraCoins } });
      expect(await listed()).toMatchObject({ extraCoins: null });
    }
  });

  it("flags a signed release only when it parses, as the detail does", async () => {
    const owner = await merchant();
    const { payment } = await mutations.createPayment(owner, INPUT);
    const flag = async () => (await queries.listMerchantPayments(owner, all)).data[0].buyerRelease;
    await db.payment.update({ where: { id: payment.id }, data: { buyerReleasePsbt: "{" } });
    expect(await flag()).toBe(false);
    const release = JSON.stringify({ psbt: "cHNidP8=", checkpoints: ["cHNidP8="] });
    await db.payment.update({ where: { id: payment.id }, data: { buyerReleasePsbt: release } });
    expect(await flag()).toBe(true);
  });
});

describe("getMerchantPaymentDetail", () => {
  it("returns the evidence to its merchant only: every settings PUT by its key, newest first", async () => {
    const owner = await merchant();
    const other = await merchant();
    const { payment } = await mutations.createPayment(owner, INPUT);
    const signed = (pubkey: string, path: string) =>
      db.signedAction.create({
        data: {
          pubkey,
          method: "PUT",
          path,
          ts: BigInt(Date.now()),
          nonce: crypto.randomUUID(),
          bodySha256: "00",
          body: "{}",
          signature: "00",
        },
      });
    // Two later payout changes by the owner; the owner's webhook PUT and another merchant's
    // settings PUT are not payout evidence.
    const second = await signed(owner, "/api/merchant/settings");
    await signed(owner, "/api/merchant/webhook");
    await signed(other, "/api/merchant/settings");
    const third = await signed(owner, "/api/merchant/settings");
    const detail = await queries.getMerchantPaymentDetail(owner, payment.id);
    expect(detail).toMatchObject({
      id: payment.id,
      description: INPUT.description,
      contractParams: null,
      buyerRelease: null,
      // This test's fee action is not really signed: it is no evidence, so it is not handed out.
      feeAddressAction: null,
    });
    const ids = detail!.payoutActions.map((a) => a.id);
    expect(ids.slice(0, 2)).toEqual([third.id, second.id]);
    expect(ids).toHaveLength(3); // + the settings action the merchant was created with
    expect(detail!.payoutActions.every((a) => a.pubkey === owner)).toBe(true);
    expect(detail!.payoutActions.every((a) => a.path === "/api/merchant/settings")).toBe(true);
    expect(await queries.getMerchantPaymentDetail(other, payment.id)).toBeNull();
  });

  it("stores the buyer's release for a paid payment only, replacing an earlier one", async () => {
    const { storeBuyerRelease } = await import("@/lib/backend/mutations-checkout");
    const owner = await merchant();
    const { payment } = await mutations.createPayment(owner, INPUT);
    const release = { psbt: "cHNidP8=", checkpoints: ["cHNidP8="] };
    // The relay is for payments on a contract version whose release needs the merchant: a new
    // payment's contract is released by the buyer alone and refuses it.
    await db.payment.update({ where: { id: payment.id }, data: { status: "paid" } });
    await expect(storeBuyerRelease(payment.id, release)).rejects.toThrow(/buyer alone/);
    expect(await db.webhookEvent.count({ where: { paymentId: payment.id } })).toBe(0);
    const v1 = CONTRACT_VERSIONS.find((v) => v.label === "v1")!;
    await db.payment.update({
      where: { id: payment.id },
      data: {
        status: "awaiting_payment",
        artifact: v1.artifact,
        disputedArtifact: v1.disputedArtifact,
      },
    });
    await expect(storeBuyerRelease(payment.id, release)).rejects.toThrow(/paid/);
    await db.payment.update({ where: { id: payment.id }, data: { status: "paid" } });
    await storeBuyerRelease(payment.id, release);
    const again = { psbt: "cHNidP8A", checkpoints: ["cHNidP8A"] };
    await storeBuyerRelease(payment.id, again);
    expect((await queries.getMerchantPaymentDetail(owner, payment.id))!.buyerRelease).toEqual(
      again
    );
    await expect(storeBuyerRelease("pay_" + "0".repeat(32), release)).rejects.toThrow(/paid/);
    // Each stored release tells the merchant to co-sign; the refused one wrote nothing.
    const events = await db.webhookEvent.findMany({ where: { paymentId: payment.id } });
    expect(events.map((e) => e.type)).toEqual(["payment.release_signed", "payment.release_signed"]);
    const payload = JSON.parse(events[0].payload!) as { type: string; data: { status: string } };
    expect(payload.data.status).toBe("paid");
  });

  it("parses the buyer's stored release and ignores a malformed one", async () => {
    const owner = await merchant();
    const { payment } = await mutations.createPayment(owner, INPUT);
    const release = { psbt: "cHNidP8=", checkpoints: ["cHNidP8="] };
    await db.payment.update({
      where: { id: payment.id },
      data: { buyerReleasePsbt: JSON.stringify(release) },
    });
    expect((await queries.getMerchantPaymentDetail(owner, payment.id))!.buyerRelease).toEqual(
      release
    );
    await db.payment.update({ where: { id: payment.id }, data: { buyerReleasePsbt: "{" } });
    expect((await queries.getMerchantPaymentDetail(owner, payment.id))!.buyerRelease).toBeNull();
  });
});

describe("a payment priced in a currency", () => {
  const price = { currency: "EUR", value: 5_000 } as const;
  const create = async (pubkey: string) =>
    (await mutations.createPayment(pubkey, { price, description: "Lunch", reference: "table-9" }))
      .payment;
  const list = (pubkey: string, search = "") =>
    queries.listMerchantPayments(pubkey, {
      page: 1,
      status: "all",
      search,
    } as MerchantPaymentsQuery);

  it("is listed, searched and cancelled without sats, and counts towards the open links", async () => {
    const pubkey = await merchant();
    const { config } = await import("@/lib/config");
    const limit = config.maxOpenPayments;
    config.maxOpenPayments = 1;
    try {
      const payment = await create(pubkey);
      await expect(create(pubkey)).rejects.toThrow(mutations.TooManyOpenPaymentsError);
      for (const search of ["", "TABLE-9", payment.id.slice(4, 14)]) {
        const found = await list(pubkey, search);
        expect(found.data, search).toMatchObject([
          { id: payment.id, amount: null, altered: false },
        ]);
      }
      expect(await mutations.cancelPayment(pubkey, payment.id)).toBe("cancelled");
      expect(await queries.getPaymentForMerchant(pubkey, payment.id)).toMatchObject({
        status: "expired",
        amount: null,
        price,
      });
    } finally {
      config.maxOpenPayments = limit;
    }
  });

  it("lists unopened, paid and sats payments, two currencies side by side", async () => {
    const pubkey = await merchant();
    const euros = await create(pubkey);
    const dollars = (
      await mutations.createPayment(pubkey, {
        price: { currency: "USD", value: 1_250 },
        description: "Coffee",
      })
    ).payment;
    const sats = (await mutations.createPayment(pubkey, { amount: 100_000, description: "Tea" }))
      .payment;
    const { paymentQuoteMac } = await import("@/lib/crypto/payment-seal");
    const quote = { id: dollars.id, amount: 20_000, fee: 330, rate: "{}" };
    await db.payment.update({
      where: { id: dollars.id, status: "created", currency: { not: null } },
      data: {
        status: "paid",
        amount: quote.amount,
        fee: quote.fee,
        rate: quote.rate,
        quoteMac: paymentQuoteMac(quote),
        paidAmount: BigInt(quote.amount),
      },
    });

    const rows = new Map((await list(pubkey)).data.map((row) => [row.id, row]));
    expect(rows.get(euros.id)).toMatchObject({ price, amount: null, altered: false });
    expect(rows.get(dollars.id)).toMatchObject({
      price: { currency: "USD", value: 1_250 },
      amount: 20_000,
      paidAmount: 20_000,
      altered: false,
    });
    expect(rows.get(sats.id)).toMatchObject({ price: null, amount: 100_000, altered: false });
  });

  it("answers the stored rate, and null for one that does not parse", async () => {
    const pubkey = await merchant();
    const { paymentQuoteMac } = await import("@/lib/crypto/payment-seal");
    const quote = {
      symbol: "BTC/USD",
      price: "100000000000000000000000",
      timestamp: 1,
      nonce: "1",
      expiry: 2,
      signature: "ab".repeat(64),
    };
    for (const [rate, expected] of [
      [JSON.stringify({ fixedAt: 1, quotes: [quote] }), { fixedAt: 1, quotes: [quote] }],
      ["{", null],
      ['{"fixedAt":1}', null],
    ] as const) {
      const { id } = await create(pubkey);
      await db.payment.update({
        where: { id, status: "created", currency: { not: null } },
        data: {
          status: "awaiting_payment",
          amount: 50_000,
          fee: 1_250,
          rate,
          quoteMac: paymentQuoteMac({ id, amount: 50_000, fee: 1_250, rate }),
        },
      });
      expect(await queries.getPaymentForMerchant(pubkey, id), rate).toMatchObject({
        amount: 50_000,
        price,
        rate: expected,
      });
    }
  });
});
