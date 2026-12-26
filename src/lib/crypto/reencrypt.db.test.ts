import { createCipheriv, randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { testKey } from "@/test/sign-request";
import { decryptString, encryptString, storedFormat, webhookSecretContext } from "./symmetric";
import { reencryptWebhookSecrets } from "./reencrypt";

let db: typeof import("@/db").db;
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
  ({ db } = await import("@/db"));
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
