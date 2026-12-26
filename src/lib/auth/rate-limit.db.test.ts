import { beforeAll, describe, expect, it } from "vitest";

type Db = typeof import("@/db").db;
let db: Db;
let consumeRateLimit: typeof import("./rate-limit").consumeRateLimit;

beforeAll(async () => {
  ({ db } = await import("@/db"));
  ({ consumeRateLimit } = await import("./rate-limit"));
});

/** What another serverless instance starts with: no memory of earlier requests. */
const newInstance = () =>
  (globalThis as { rateLimitBuckets?: Map<string, unknown> }).rateLimitBuckets!.clear();

describe("shared rate limit", () => {
  it("holds across instances and starts over when the window ends", async () => {
    const key = `db:${crypto.randomUUID()}`;
    for (let i = 0; i < 3; i++) {
      newInstance();
      expect(await consumeRateLimit(key, 3, 60_000)).toBe(true);
    }
    newInstance();
    expect(await consumeRateLimit(key, 3, 60_000)).toBe(false);

    await db.rateLimit.updateMany({ data: { resetAt: new Date(Date.now() - 1_000) } });
    newInstance();
    expect(await consumeRateLimit(key, 3, 60_000)).toBe(true);
  });

  it("counts simultaneous requests one by one and stores no address", async () => {
    await db.rateLimit.deleteMany();
    const key = "db:ip:203.0.113.77";
    newInstance();
    // Each call counts in memory first, so the instance budget is raised above the shared one.
    const results = await Promise.all(
      Array.from({ length: 8 }, () => consumeRateLimit(key, 8, 60_000))
    );
    expect(results.every(Boolean)).toBe(true);
    const rows = await db.rateLimit.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0].count).toBe(8);
    expect(rows[0].key).toMatch(/^[0-9a-f]{64}$/);
    // The window is a minute from now, in UTC like every timestamp.
    expect(Math.abs(rows[0].resetAt.getTime() - Date.now() - 60_000)).toBeLessThan(10_000);
  });
});
