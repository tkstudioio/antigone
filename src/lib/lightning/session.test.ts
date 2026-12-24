import { afterEach, describe, expect, it, vi } from "vitest";

import { SESSION_RETRY_MS, startLightningSession } from "./session";

/** Web Locks for one name, shared by the "tabs" of a test: a queue, `steal` and `signal`. */
function fakeLocks() {
  type Waiter = { grant(): void };
  const queue: Waiter[] = [];
  let holder: { broken(): void } | null = null;
  const next = () => {
    if (!holder) queue.shift()?.grant();
  };
  const request = (
    _name: string,
    options: { steal?: boolean; signal?: AbortSignal },
    run: () => Promise<unknown>
  ) =>
    new Promise((resolve, reject) => {
      const waiter: Waiter = {
        grant() {
          const mine = { broken: () => reject(new Error("AbortError")) };
          holder = mine;
          void run()
            .then(resolve, reject)
            .finally(() => {
              if (holder === mine) holder = null;
              next();
            });
        },
      };
      if (options.steal) {
        const previous = holder;
        waiter.grant();
        previous?.broken();
        return;
      }
      options.signal?.addEventListener("abort", () => {
        const at = queue.indexOf(waiter);
        if (at < 0) return;
        queue.splice(at, 1);
        reject(new Error("AbortError"));
      });
      queue.push(waiter);
      next();
    });
  return { request } as unknown as Pick<LockManager, "request">;
}

function tab(locks: Pick<LockManager, "request"> | undefined, failures = 0) {
  let left = failures;
  const running = new Set<number>();
  let opened = 0;
  const onError = vi.fn();
  const session = startLightningSession({
    name: "test",
    locks,
    onError,
    open: async () => {
      if (left-- > 0) throw new Error("offline");
      const id = ++opened;
      running.add(id);
      return { id, [Symbol.asyncDispose]: async () => void running.delete(id) };
    },
  });
  return { session, onError, running, opened: () => opened };
}

const settle = () => vi.waitFor(() => Promise.resolve()).then(() => new Promise(setImmediate));

afterEach(() => vi.useRealTimers());

describe("startLightningSession", () => {
  it("opens the client by itself, in one tab only", async () => {
    const locks = fakeLocks();
    const a = tab(locks);
    const b = tab(locks);
    await settle();
    expect([a.running.size, b.running.size]).toEqual([1, 0]);
  });

  it("the next tab takes over when the leading one stops", async () => {
    const locks = fakeLocks();
    const a = tab(locks);
    const b = tab(locks);
    await settle();
    await a.session.stop();
    await settle();
    expect([a.running.size, b.running.size]).toEqual([0, 1]);
  });

  it("the tab that acts takes the lead, and gives it back when it stops", async () => {
    const locks = fakeLocks();
    const a = tab(locks);
    const b = tab(locks);
    await settle();
    await b.session.client();
    await settle();
    expect([a.running.size, b.running.size]).toEqual([0, 1]);
    await b.session.stop();
    await settle();
    expect([a.running.size, b.running.size]).toEqual([1, 0]);
    await a.session.client();
    expect(a.running.size).toBe(1);
  });

  it("keeps one client per lead, and restart replaces it", async () => {
    const a = tab(fakeLocks());
    const first = await a.session.client();
    expect(await a.session.client()).toBe(first);
    await a.session.restart();
    expect((await a.session.client()).id).toBe(2);
    expect([...a.running]).toEqual([2]);
  });

  it("works without Web Locks", async () => {
    const a = tab(undefined);
    await settle();
    expect(a.running.size).toBe(1);
    await a.session.stop();
    expect(a.running.size).toBe(0);
    await expect(a.session.client()).rejects.toThrow("locked");
  });

  it("reports a failure to open and tries again", async () => {
    vi.useFakeTimers();
    const a = tab(fakeLocks(), 1);
    await vi.advanceTimersByTimeAsync(0);
    expect(a.onError).toHaveBeenLastCalledWith("offline");
    await vi.advanceTimersByTimeAsync(SESSION_RETRY_MS);
    expect(a.onError).toHaveBeenLastCalledWith(null);
    expect(a.running.size).toBe(1);
  });
});
