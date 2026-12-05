import { beforeAll, describe, expect, it } from "vitest";
import { testKey } from "@/test/sign-request";

type Db = typeof import("@/db").db;
let db: Db;
let mutations: typeof import("@/lib/backend/mutations-api-keys");
let queries: typeof import("@/lib/backend/query-api-keys");
let auth: typeof import("@/lib/api-keys");

beforeAll(async () => {
  ({ db } = await import("@/db"));
  mutations = await import("@/lib/backend/mutations-api-keys");
  queries = await import("@/lib/backend/query-api-keys");
  auth = await import("@/lib/api-keys");
});

async function account() {
  const { pubkey } = testKey();
  await db.account.create({ data: { pubkey, username: "merchant" } });
  return pubkey;
}

const bearer = (secret: string) => `Bearer ${secret}`;

describe("api keys", () => {
  it("round trip: create then authenticate returns the merchant and sets lastUsedAt", async () => {
    const pubkey = await account();
    const key = (await mutations.createApiKey(pubkey, "Shop"))!;
    expect(await auth.authenticateApiKey(bearer(key.secret))).toEqual({
      merchantPubkey: pubkey,
      suspended: false,
    });
    const row = await db.apiKey.findUniqueOrThrow({ where: { id: key.id } });
    expect(row.lastUsedAt).not.toBeNull();
  });

  it("never stores the secret", async () => {
    const pubkey = await account();
    const key = (await mutations.createApiKey(pubkey, "Shop"))!;
    const row = await db.apiKey.findUniqueOrThrow({ where: { id: key.id } });
    expect(JSON.stringify(row)).not.toContain(key.secret);
    expect(JSON.stringify(await queries.listApiKeys(pubkey))).not.toContain(row.hash);
  });

  it("rejects a wrong secret with a valid prefix, a missing Bearer and an unknown key", async () => {
    const pubkey = await account();
    const key = (await mutations.createApiKey(pubkey, "Shop"))!;
    const forged = key.secret.slice(0, 12) + "x".repeat(key.secret.length - 12);
    expect(await auth.authenticateApiKey(bearer(forged))).toBeNull();
    expect(await auth.authenticateApiKey(key.secret)).toBeNull();
    expect(await auth.authenticateApiKey(null)).toBeNull();
    expect(await auth.authenticateApiKey(bearer("sk_unknownunknown"))).toBeNull();
  });

  it("revoked key -> null; revoking twice keeps the first revokedAt", async () => {
    const pubkey = await account();
    const key = (await mutations.createApiKey(pubkey, "Shop"))!;
    expect(await mutations.revokeApiKey(pubkey, key.id)).toBe(true);
    const first = (await db.apiKey.findUniqueOrThrow({ where: { id: key.id } })).revokedAt;
    expect(await mutations.revokeApiKey(pubkey, key.id)).toBe(true);
    const second = (await db.apiKey.findUniqueOrThrow({ where: { id: key.id } })).revokedAt;
    expect(second).toEqual(first);
    expect(await auth.authenticateApiKey(bearer(key.secret))).toBeNull();
  });

  it("cannot revoke another merchant's key or an unknown id", async () => {
    const owner = await account();
    const other = await account();
    const key = (await mutations.createApiKey(owner, "Shop"))!;
    expect(await mutations.revokeApiKey(other, key.id)).toBe(false);
    expect(await mutations.revokeApiKey(owner, 999999999)).toBe(false);
    expect(await auth.authenticateApiKey(bearer(key.secret))).not.toBeNull();
  });

  it("suspended merchant -> suspended: true and lastUsedAt untouched", async () => {
    const pubkey = await account();
    const action = await db.signedAction.create({
      data: {
        pubkey,
        method: "PUT",
        path: "/x",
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
        displayName: "S",
        payoutAddress: "a",
        settingsActionId: action.id,
        suspendedAt: new Date(),
      },
    });
    const key = (await mutations.createApiKey(pubkey, "Shop"))!;
    expect(await auth.authenticateApiKey(bearer(key.secret))).toEqual({
      merchantPubkey: pubkey,
      suspended: true,
    });
    const row = await db.apiKey.findUniqueOrThrow({ where: { id: key.id } });
    expect(row.lastUsedAt).toBeNull();
  });

  it("allows at most 10 active keys; revoking frees a slot", async () => {
    const pubkey = await account();
    const created = [];
    for (let i = 0; i < 10; i++) created.push((await mutations.createApiKey(pubkey, `k${i}`))!);
    expect(await mutations.createApiKey(pubkey, "extra")).toBeNull();
    await mutations.revokeApiKey(pubkey, created[0].id);
    expect(await mutations.createApiKey(pubkey, "extra")).not.toBeNull();
  });
});
