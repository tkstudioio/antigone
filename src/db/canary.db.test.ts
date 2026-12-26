import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { testKey } from "@/test/sign-request";

let rawDb: typeof import("@/db").rawDb;
let assertKeyOpensDatabase: typeof import("./canary").assertKeyOpensDatabase;
const RIGHT = process.env.AT_REST_KEY!;
const WRONG = Buffer.alloc(32, 99).toString("base64");

beforeAll(async () => {
  let db;
  ({ db, rawDb } = await import("@/db"));
  ({ assertKeyOpensDatabase } = await import("./canary"));
  await db.account.create({ data: { pubkey: testKey().pubkey, username: "canary" } });
});
afterEach(() => vi.unstubAllEnvs());

describe("assertKeyOpensDatabase", () => {
  it("refuses a well-formed key the database was not encrypted with", async () => {
    await expect(assertKeyOpensDatabase()).resolves.toBeUndefined();
    vi.stubEnv("AT_REST_KEY", WRONG);
    await expect(assertKeyOpensDatabase()).rejects.toThrow("is not the key");
    // While rotating, the old key is still in the keyring.
    vi.stubEnv("AT_REST_KEY_PREVIOUS", RIGHT);
    await expect(assertKeyOpensDatabase()).resolves.toBeUndefined();
  });

  it("does not stop a start for one damaged row", async () => {
    const [first] = await rawDb.account.findMany({ orderBy: { createdAt: "asc" }, take: 1 });
    await rawDb.account.update({ where: { pubkey: first.pubkey }, data: { username: "enc:x" } });
    await rawDb.account.create({
      data: { pubkey: testKey().pubkey, username: first.username, createdAt: new Date(0) },
    });
    await expect(assertKeyOpensDatabase()).resolves.toBeUndefined();
    await rawDb.account.update({
      where: { pubkey: first.pubkey },
      data: { username: first.username },
    });
  });
});
