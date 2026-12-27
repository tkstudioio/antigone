import { createCipheriv, randomBytes } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { testKey } from "@/test/sign-request";
import { decryptString, encryptString, storedFormat, webhookSecretContext } from "./symmetric";
import { assertPaymentTerms, referenceIndexes } from "./payment-seal";
import { reencryptWebhookSecrets, resealColumns } from "./reencrypt";

let db: typeof import("@/db").db;
let rawDb: typeof import("@/db").rawDb;
const OLD = Buffer.alloc(32, 21);
const NEW = Buffer.alloc(32, 22);

function v1(plaintext: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", OLD, iv);
  const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return Buffer.concat([Buffer.from([1]), iv, cipher.getAuthTag(), ct]).toString("base64");
}

async function merchant(stored: (pubkey: string) => string | null) {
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
      signature: "00",
    },
  });
  await db.merchant.create({
    data: {
      pubkey,
      displayName: "Shop",
      payoutAddress: "tark1x",
      settingsActionId: action.id,
      webhookSecretEnc: stored(pubkey),
    },
  });
  return pubkey;
}
const stored = async (pubkey: string) =>
  (await db.merchant.findUniqueOrThrow({ where: { pubkey } })).webhookSecretEnc!;

beforeAll(async () => {
  ({ db, rawDb } = await import("@/db"));
});
beforeEach(async () => {
  // The database is shared with the other files: only this file's secrets count.
  await db.merchant.updateMany({ data: { webhookSecretEnc: null } });
  vi.stubEnv("AT_REST_KEY", OLD.toString("base64"));
  vi.stubEnv("AT_REST_KEY_PREVIOUS", "");
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await db.merchant.updateMany({ data: { webhookSecretEnc: null } });
});

describe("reencryptWebhookSecrets", () => {
  it("moves v1 and old-key secrets to the current key, once", async () => {
    const legacy = await merchant(() => v1("whsec_legacy"));
    const old = await merchant((pk) => encryptString("whsec_old", webhookSecretContext(pk)));
    await merchant(() => null);
    vi.stubEnv("AT_REST_KEY", NEW.toString("base64"));
    vi.stubEnv("AT_REST_KEY_PREVIOUS", OLD.toString("base64"));

    const before = await stored(legacy);
    expect(await reencryptWebhookSecrets(db, { apply: false })).toMatchObject({
      total: 2,
      reencrypted: 2,
    });
    expect(await stored(legacy)).toBe(before);

    expect(await reencryptWebhookSecrets(db, { apply: true })).toMatchObject({ reencrypted: 2 });
    vi.stubEnv("AT_REST_KEY_PREVIOUS", "");
    for (const [pubkey, secret] of [
      [legacy, "whsec_legacy"],
      [old, "whsec_old"],
    ]) {
      expect(storedFormat(await stored(pubkey))).toBe("current");
      expect(decryptString(await stored(pubkey), webhookSecretContext(pubkey))).toBe(secret);
    }
    expect(await reencryptWebhookSecrets(db, { apply: true })).toMatchObject({
      total: 2,
      current: 2,
      reencrypted: 0,
    });
  });

  it("does not bless a v1 secret two merchants share, nor one it cannot read", async () => {
    const copy = v1("whsec_victim");
    const [victim, thief] = [await merchant(() => copy), await merchant(() => copy)];
    const other = await merchant(() => encryptString("x", webhookSecretContext(victim)));
    const report = await reencryptWebhookSecrets(db, { apply: true });
    expect(report.duplicated).toEqual([victim, thief].sort());
    expect(report.unreadable).toEqual([other]);
    expect(report.reencrypted).toBe(0);
    expect(await stored(thief)).toBe(copy);
  });
});

describe("resealColumns", () => {
  const paymentData = (merchantPubkey: string, id: string) => ({
    id,
    merchantPubkey,
    nonce: "00".repeat(32),
    amount: 1000,
    fee: 330,
    feeBps: 100,
    description: "Two coffees",
    reference: "Order-42",
    artifact: "{}",
    disputedArtifact: "{}",
    expiresAt: new Date(),
  });
  const tables = async (options: { apply: boolean; adoptPlaintext: boolean }) =>
    Object.fromEntries((await resealColumns(rawDb, options)).map((r) => [r.table, r]));

  // The database is shared with the other files, and their rows were made with another key.
  beforeEach(async () => {
    await rawDb.payment.deleteMany();
    await rawDb.setting.deleteMany();
    await rawDb.merchant.deleteMany();
    await rawDb.signedAction.deleteMany();
    await rawDb.apiKey.deleteMany();
    await rawDb.account.deleteMany();
  });
  // ...and rows of this file are made with keys the next files do not have.
  afterEach(async () => {
    vi.restoreAllMocks();
    await rawDb.payment.deleteMany();
    await rawDb.merchant.deleteMany();
    await rawDb.signedAction.deleteMany();
    await rawDb.account.deleteMany();
  });

  it("moves values, seals and the reference index to the current key, once", async () => {
    const pubkey = await merchant(() => null);
    const payment = await db.payment.create({ data: paymentData(pubkey, "pay_a") });
    await rawDb.payment.update({
      where: { id: "pay_a" },
      data: { updatedAt: new Date("2026-01-01") },
    });
    vi.stubEnv("AT_REST_KEY", NEW.toString("base64"));
    vi.stubEnv("AT_REST_KEY_PREVIOUS", OLD.toString("base64"));
    const before = await rawDb.payment.findUniqueOrThrow({ where: { id: "pay_a" } });

    const dry = await tables({ apply: false, adoptPlaintext: false });
    expect(dry.payment).toMatchObject({ rows: 1, resealed: 1, current: 0 });
    expect(await rawDb.payment.findUniqueOrThrow({ where: { id: "pay_a" } })).toEqual(before);

    const done = await tables({ apply: true, adoptPlaintext: false });
    expect(done.payment).toMatchObject({ resealed: 1, plaintext: [], altered: [], unreadable: [] });
    expect(done.account).toMatchObject({ rows: 1, resealed: 1 });
    expect(done.merchant).toMatchObject({ rows: 1, resealed: 1 });

    // The old key can go.
    vi.stubEnv("AT_REST_KEY_PREVIOUS", "");
    const row = await db.payment.findUniqueOrThrow({ where: { id: "pay_a" } });
    expect(row).toMatchObject({ description: "Two coffees", reference: "Order-42" });
    expect(() => assertPaymentTerms(row)).not.toThrow();
    expect(referenceIndexes(pubkey, "order-42")).toEqual([row.referenceIndex]);
    expect(row.termsMac).not.toBe(payment.termsMac);
    // The disputes page reads this date.
    expect(row.updatedAt).toEqual(new Date("2026-01-01"));
    const again = await tables({ apply: true, adoptPlaintext: false });
    expect(again.payment).toMatchObject({ rows: 1, current: 1, resealed: 0 });
  });

  it("encrypts and seals rows from before the columns only when asked to", async () => {
    const pubkey = await merchant(() => null);
    await rawDb.payment.create({ data: paymentData(pubkey, "pay_old") });
    const body = '{"displayName":"Shop",  "payoutAddress":"tark1x"}';
    const action = await rawDb.signedAction.create({
      data: {
        pubkey,
        method: "PUT",
        path: "/api/merchant/settings",
        ts: BigInt(1),
        nonce: crypto.randomUUID(),
        bodySha256: "00",
        body,
        signature: "00",
      },
    });

    const refused = await tables({ apply: true, adoptPlaintext: false });
    expect(refused.payment).toMatchObject({ resealed: 0, plaintext: ["pay_old"] });
    expect(refused.signed_action.plaintext).toEqual([action.nonce]);

    const adopted = await tables({ apply: true, adoptPlaintext: true });
    expect(adopted.payment).toMatchObject({ resealed: 1, plaintext: [] });
    const row = await db.payment.findUniqueOrThrow({ where: { id: "pay_old" } });
    expect(row.description).toBe("Two coffees");
    expect(() => assertPaymentTerms(row)).not.toThrow();
    const stored = await db.signedAction.findUniqueOrThrow({ where: { id: action.id } });
    expect(stored.body).toBe(body);
    const last = await tables({ apply: true, adoptPlaintext: false });
    expect(last.payment).toMatchObject({ current: 1, plaintext: [] });
  });

  it("never repairs a payment whose terms were changed, nor a value of another row", async () => {
    const pubkey = await merchant(() => null);
    await db.payment.create({ data: paymentData(pubkey, "pay_a") });
    await db.payment.create({ data: paymentData(pubkey, "pay_b") });
    await rawDb.payment.update({ where: { id: "pay_a" }, data: { amount: 5 } });
    const a = await rawDb.payment.findUniqueOrThrow({ where: { id: "pay_a" } });
    await rawDb.payment.update({ where: { id: "pay_b" }, data: { reference: a.reference } });
    for (const adoptPlaintext of [false, true]) {
      const { payment } = await tables({ apply: true, adoptPlaintext });
      expect(payment).toMatchObject({
        resealed: 0,
        current: 0,
        altered: ["pay_a"],
        unreadable: ["pay_b"],
      });
    }
  });

  it("does not undo a change made meanwhile", async () => {
    const pubkey = await merchant(() => null);
    vi.stubEnv("AT_REST_KEY", NEW.toString("base64"));
    vi.stubEnv("AT_REST_KEY_PREVIOUS", OLD.toString("base64"));
    const findMany = rawDb.account.findMany.bind(rawDb.account);
    const racing = {
      ...Object.fromEntries(
        ["merchant", "apiKey", "signedAction", "payment", "webhookEvent"].map((m) => [
          m,
          rawDb[m as "merchant"],
        ])
      ),
      account: {
        updateMany: rawDb.account.updateMany.bind(rawDb.account),
        findMany: async (args: never) => {
          const rows = await findMany(args);
          await db.account.update({ where: { pubkey }, data: { username: "renamed" } });
          return rows;
        },
      },
    } as unknown as typeof rawDb;
    const report = (await resealColumns(racing, { apply: true, adoptPlaintext: false })).find(
      (r) => r.table === "account"
    );
    expect(report).toMatchObject({ rows: 1, changed: 1, resealed: 0 });
    const { username } = await db.account.findUniqueOrThrow({ where: { pubkey } });
    expect(username).toBe("renamed");
  });
});
