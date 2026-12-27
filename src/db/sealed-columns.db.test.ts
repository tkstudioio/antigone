import { ArkAddress } from "@arkade-os/sdk";
import { schnorr } from "@noble/curves/secp256k1.js";
import { hex } from "@scure/base";
import { Prisma } from "@prisma/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { OPERATOR } from "@/lib/contract/fixtures";
import { FEE_SETTINGS_PATH } from "@/lib/fee-address";
import { PAYMENT_ACCESS_HEADER, linkOfHash } from "@/lib/link-pin";
import { signedRequest, testKey } from "@/test/sign-request";

const OPERATOR_INFO = { ...OPERATOR, dust: 330 };
vi.mock("@/lib/ark/operator", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ark/operator")>()),
  getOperatorInfo: vi.fn(async () => OPERATOR_INFO),
}));
let session: { user: { pubkey: string; isAdmin: boolean } } | null = null;
vi.mock("next-auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next-auth")>()),
  getServerSession: vi.fn(async () => session),
}));

const arbiter = testKey();
const arkAddress = () =>
  new ArkAddress(
    hex.decode(OPERATOR.signerPubkey).slice(1),
    schnorr.getPublicKey(schnorr.utils.randomSecretKey()),
    "tark"
  ).encode();

let db: typeof import("@/db").db;
let rawDb: typeof import("@/db").rawDb;

beforeAll(async () => {
  process.env.ADMIN_PUBKEY = arbiter.pubkey;
  process.env.NEXTAUTH_SECRET = "test-secret";
  ({ db, rawDb } = await import("@/db"));
});
beforeEach(async () => {
  await db.payment.deleteMany();
  await db.setting.deleteMany();
});
afterEach(() => vi.restoreAllMocks());

type Key = ReturnType<typeof testKey>;
type Handler = (req: never, ctx: { params: Promise<never> }) => Promise<Response>;
let ip = 0;

/** Calls a route as its real client does: a signed request over the real handler. */
async function call(
  route: { [method: string]: unknown },
  key: Key,
  method: string,
  path: string,
  body: object,
  params: object = {},
  token = ""
) {
  const req = signedRequest({ privateKey: key.privateKey, path, body, method });
  req.headers.set(PAYMENT_ACCESS_HEADER, token);
  req.headers.set("x-forwarded-for", `198.51.100.${++ip}`);
  const res = await (route[method] as Handler)(req as never, {
    params: Promise.resolve(params as never),
  });
  const answer = await res.json();
  expect(res.status, JSON.stringify(answer)).toBeLessThan(300);
  return answer;
}

/** Every text value of every table, found through the catalogue: a new column is covered too. */
async function dump(): Promise<{ where: string; text: string }[]> {
  const columns = await rawDb.$queryRaw<{ table_name: string; column_name: string }[]>`
    SELECT table_name, column_name FROM information_schema.columns
    WHERE table_schema = 'public' AND data_type = 'text'`;
  const found: { where: string; text: string }[] = [];
  for (const { table_name, column_name } of columns) {
    const rows = await rawDb.$queryRaw<{ text: string }[]>`
      SELECT ${Prisma.raw(`"${column_name}"`)} AS text FROM ${Prisma.raw(`"${table_name}"`)}
      WHERE ${Prisma.raw(`"${column_name}"`)} IS NOT NULL`;
    found.push(...rows.map(({ text }) => ({ where: `${table_name}.${column_name}`, text })));
  }
  return found;
}

/** The main flows, over the real routes, with a marker in every text a person or a shop writes. */
async function runFlows() {
  const merchant = testKey();
  session = { user: { pubkey: arbiter.pubkey, isAdmin: true } };
  await call(await import("@/app/api/admin/settings/route"), arbiter, "PUT", FEE_SETTINGS_PATH, {
    feeBps: 100,
    feeAddress: arkAddress(),
  });
  await call(
    await import("@/app/api/auth/register/route"),
    merchant,
    "POST",
    "/api/auth/register",
    {
      pubkey: merchant.pubkey,
      username: "zmark-username",
    }
  );
  session = { user: { pubkey: merchant.pubkey, isAdmin: false } };
  const put = async (name: "settings" | "webhook" | "checkout-settings", body: object) =>
    call(
      await (name === "settings"
        ? import("@/app/api/merchant/settings/route")
        : name === "webhook"
          ? import("@/app/api/merchant/webhook/route")
          : import("@/app/api/merchant/checkout-settings/route")),
      merchant,
      "PUT",
      `/api/merchant/${name}`,
      body
    );
  await put("settings", { displayName: "zmark-shop", payoutAddress: arkAddress() });
  await put("webhook", { webhookUrl: "https://hooks.example/zmark-webhook" });
  await put("checkout-settings", {
    defaultLinkTtlMinutes: null,
    defaultSuccessUrl: "https://shop.example/zmark-default-ok",
    defaultCancelUrl: "https://shop.example/zmark-default-no",
  });

  const { createPayment } = await import("@/lib/backend/mutations-payments");
  const { payment } = await createPayment(
    merchant.pubkey,
    {
      amount: 100_000,
      description: "zmark-description",
      items: [{ name: "zmark-item", unitPrice: 100_000, quantity: 1 }],
      reference: "zmark-reference",
      metadata: { note: "zmark-metadata" },
      successUrl: "https://shop.example/zmark-ok",
      cancelUrl: "https://shop.example/zmark-no",
    },
    "idempotency-1"
  );
  const dashboard = await call(
    await import("@/app/api/merchant/payments/route"),
    merchant,
    "POST",
    "/api/merchant/payments",
    { amount: 50_000, description: "zmark-dashboard" }
  );

  const { id } = payment;
  const buyer = testKey();
  await call(
    await import("@/app/api/pay/[id]/contract/route"),
    buyer,
    "POST",
    `/api/pay/${id}/contract`,
    { pubkey: buyer.pubkey, buyerRefundAddress: arkAddress() },
    { id },
    linkOfHash(new URL(payment.checkoutUrl).hash)!.token
  );
  // The watcher's transition, which writes the webhook event.
  const { transition } = await import("@/lib/backend/mutations-sync");
  await transition(id, "awaiting_payment", "paid", { paidAt: new Date() });
  await call(
    await import("@/app/api/pay/[id]/dispute/route"),
    buyer,
    "POST",
    `/api/pay/${id}/dispute`,
    { reason: "zmark-dispute", txid: "ab".repeat(32) },
    { id }
  );
  return { merchant, buyer, id, dashboardId: dashboard.id as string };
}

describe("the sealed columns", () => {
  it("leave nothing a shop or a person wrote readable in the database", async () => {
    const { merchant, id } = await runFlows();

    const leaks = (await dump()).filter(({ text }) => text.includes("zmark"));
    expect(leaks.map(({ where }) => where)).toEqual([]);

    // The app still reads all of it.
    const payment = await db.payment.findUniqueOrThrow({
      where: { id },
      include: {
        merchant: { include: { account: true } },
        webhookEvents: true,
        disputeAction: true,
      },
    });
    expect(payment).toMatchObject({
      description: "zmark-description",
      items: JSON.stringify([{ name: "zmark-item", unitPrice: 100_000, quantity: 1 }]),
      reference: "zmark-reference",
      metadata: JSON.stringify({ note: "zmark-metadata" }),
      successUrl: "https://shop.example/zmark-ok",
      cancelUrl: "https://shop.example/zmark-no",
      disputeReason: "zmark-dispute",
    });
    expect(payment.merchant).toMatchObject({
      pubkey: merchant.pubkey,
      displayName: "zmark-shop",
      webhookUrl: "https://hooks.example/zmark-webhook",
      defaultSuccessUrl: "https://shop.example/zmark-default-ok",
    });
    expect(payment.merchant.account.username).toBe("zmark-username");
    expect(JSON.parse(payment.webhookEvents[0].payload!).data.reference).toBe("zmark-reference");
    // Byte for byte what was signed.
    const { bodySha256Hex } = await import("@/lib/auth/signed-envelope");
    const { body, bodySha256 } = payment.disputeAction!;
    expect(bodySha256Hex(new TextEncoder().encode(body!))).toBe(bodySha256);
  });

  it("are decrypted only when read: lists and the watch loop do not touch the rest", async () => {
    const { merchant, id } = await runFlows();
    // Nothing opens these any more.
    await rawDb.payment.update({
      where: { id },
      data: { metadata: "enc:broken", disputeReason: "enc:x" },
    });

    const { listMerchantPayments } = await import("@/lib/backend/query-payments");
    const list = await listMerchantPayments(merchant.pubkey, {
      page: 1,
      status: "all",
      search: "",
    });
    expect(list.data.map((row) => row.description).sort()).toEqual([
      "zmark-dashboard",
      "zmark-description",
    ]);
    // What the tick loads works with no key at all.
    vi.stubEnv("AT_REST_KEY", "");
    const { loadRows } = await import("@/lib/backend/mutations-sync");
    const [row] = await loadRows([id]);
    expect(JSON.stringify({ ...row, paidAmount: null })).toContain(id);
    vi.unstubAllEnvs();

    const whole = await db.payment.findUniqueOrThrow({ where: { id } });
    expect(whole.description).toBe("zmark-description");
    expect(() => whole.metadata).toThrow(/payment.metadata of row pay_/);
  });

  it("refuse a value copied from another row, and plaintext", async () => {
    const { id, dashboardId } = await runFlows();
    const other = await rawDb.payment.findUniqueOrThrow({ where: { id: dashboardId } });
    await rawDb.payment.update({ where: { id }, data: { description: other.description } });
    const copied = await db.payment.findUniqueOrThrow({ where: { id } });
    expect(() => copied.description).toThrow(/does not open/);
    await rawDb.payment.update({ where: { id }, data: { description: "Pay the attacker" } });
    const plain = await db.payment.findUniqueOrThrow({ where: { id } });
    expect(() => plain.description).toThrow(/plaintext/);
    await db.payment.deleteMany();
  });

  it("hold in interactive and batch transactions, upserts and bulk inserts", async () => {
    const [a, b, c] = [testKey(), testKey(), testKey()];
    await db.$transaction(async (tx) => {
      await tx.account.create({ data: { pubkey: a.pubkey, username: "zmark-a" } });
    });
    await db.$transaction([
      db.account.create({ data: { pubkey: b.pubkey, username: "zmark-b" } }),
      db.account.update({ where: { pubkey: a.pubkey }, data: { username: "zmark-a2" } }),
    ]);
    await db.account.createMany({ data: [{ pubkey: c.pubkey, username: "zmark-c" }] });
    const upsert = { where: { pubkey: c.pubkey }, update: { username: "zmark-c2" } };
    await db.account.upsert({ ...upsert, create: { pubkey: c.pubkey, username: "zmark-c3" } });

    const where = { pubkey: { in: [a.pubkey, b.pubkey, c.pubkey] } };
    const stored = await rawDb.account.findMany({ where });
    expect(stored.every((row) => row.username.startsWith("enc:"))).toBe(true);
    // Only the asked fields come back, the row key used to decrypt is not one of them.
    const read = await db.account.findMany({ where, select: { username: true } });
    expect(read.map((row) => JSON.stringify(row)).sort()).toEqual([
      '{"username":"zmark-a2"}',
      '{"username":"zmark-b"}',
      '{"username":"zmark-c2"}',
    ]);
  });

  it("never print a value in a database error", async () => {
    const { pubkey } = testKey();
    const data = { pubkey, username: "zmark-secret", unknownColumn: 1 } as never;
    const error = await db.account.create({ data }).catch((e: Error) => e);
    expect(error).toBeInstanceOf(Error);
    expect(`${(error as Error).message}${(error as Error).stack}`).not.toContain("zmark-secret");
  });
});
