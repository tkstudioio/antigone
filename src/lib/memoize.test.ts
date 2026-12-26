import { afterEach, describe, expect, it, vi } from "vitest";
import { memoize } from "./memoize";

afterEach(() => vi.useRealTimers());

describe("memoize", () => {
  it("shares one read per period", async () => {
    vi.useFakeTimers();
    let n = 0;
    const get = memoize(async () => ++n, 1000);
    expect(await Promise.all([get(), get()])).toEqual([1, 1]);
    vi.advanceTimersByTime(1000);
    expect(await get()).toBe(2);
  });

  it("does not keep a failure", async () => {
    const load = vi.fn().mockRejectedValueOnce(new Error("down")).mockResolvedValue("ok");
    const get = memoize<string>(load, 60_000);
    await expect(get()).rejects.toThrow("down");
    await expect(get()).resolves.toBe("ok");
  });
});
