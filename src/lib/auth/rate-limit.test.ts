import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const queryRaw = vi.fn();
vi.mock("@/db", () => ({ db: { $queryRaw: (...args: unknown[]) => queryRaw(...args) } }));

const { MAX_LOCAL_BUCKETS, consumeRateLimit, localRateLimit } = await import("./rate-limit");

const unique = () => `test:${crypto.randomUUID()}`;

beforeEach(() => {
  queryRaw.mockReset();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("localRateLimit", () => {
  it("allows `limit` requests per window", () => {
    vi.useFakeTimers();
    const key = unique();
    expect([1, 2, 3].map(() => localRateLimit(key, 2, 1000))).toEqual([true, true, false]);
    vi.advanceTimersByTime(1000);
    expect(localRateLimit(key, 2, 1000)).toBe(true);
  });

  it("forgets the oldest buckets rather than growing without bound", () => {
    const old = unique();
    expect(localRateLimit(old, 1, 60_000)).toBe(true);
    for (let i = 0; i < MAX_LOCAL_BUCKETS; i++) localRateLimit(`flood:${i}`, 1, 60_000);
    expect(localRateLimit(old, 1, 60_000)).toBe(true);
  });
});

describe("consumeRateLimit", () => {
  it("fails open to the instance budget when the shared counter errors", async () => {
    queryRaw.mockRejectedValue(new Error("db down"));
    const key = unique();
    expect(await consumeRateLimit(key, 2, 60_000)).toBe(true);
    expect(await consumeRateLimit(key, 2, 60_000)).toBe(true);
    expect(await consumeRateLimit(key, 2, 60_000)).toBe(false);
  });

  it("does not wait for a shared counter that hangs", async () => {
    vi.useFakeTimers();
    queryRaw.mockReturnValue(new Promise(() => {}));
    const result = consumeRateLimit(unique(), 2, 60_000);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await result).toBe(true);
  });

  it("refuses over the shared budget, then without asking again", async () => {
    queryRaw.mockResolvedValue([{ count: 6, remaining_ms: 30_000 }]);
    const key = unique();
    expect(await consumeRateLimit(key, 5, 60_000)).toBe(false);
    expect(await consumeRateLimit(key, 5, 60_000)).toBe(false);
    expect(queryRaw).toHaveBeenCalledTimes(1);
  });
});
