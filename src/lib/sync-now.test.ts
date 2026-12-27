import { describe, expect, it, vi } from "vitest";
import { SYNC_RETRIES, syncAfterAction, type SyncAnswer } from "./sync-now";

function ports(answers: (SyncAnswer | null | Error)[]) {
  const post = vi.fn(async () => {
    const next = answers.shift();
    if (next instanceof Error) throw next;
    return next ?? null;
  });
  const sleep = vi.fn(async () => {});
  const later = vi.fn();
  return { post, sleep, later };
}

describe("syncAfterAction", () => {
  it("stops after a sync that read the coins", async () => {
    const p = ports([{ read: true }]);
    await syncAfterAction(p);
    expect(p.post).toHaveBeenCalledTimes(1);
    expect(p.sleep).not.toHaveBeenCalled();
  });

  it("treats an answer without the field as read (an older gateway)", async () => {
    const p = ports([{}]);
    await syncAfterAction(p);
    expect(p.post).toHaveBeenCalledTimes(1);
  });

  it("waits and asks again when the answer came from the stored status", async () => {
    const p = ports([{ read: false, retryAfterMs: 1_200 }, { read: true }]);
    await syncAfterAction(p);
    expect(p.sleep).toHaveBeenCalledWith(1_200);
    expect(p.post).toHaveBeenCalledTimes(2);
  });

  it("gives up after the retries", async () => {
    const p = ports(Array.from({ length: 10 }, () => ({ read: false, retryAfterMs: 10 })));
    await syncAfterAction(p);
    expect(p.post).toHaveBeenCalledTimes(SYNC_RETRIES + 1);
    expect(p.sleep).toHaveBeenCalledTimes(SYNC_RETRIES);
  });

  it("leaves a long wait to one background retry", async () => {
    const p = ports([{ read: false, retryAfterMs: 30_000 }, { read: true }]);
    await syncAfterAction(p);
    expect(p.sleep).not.toHaveBeenCalled();
    expect(p.later).toHaveBeenCalledTimes(1);
    expect(p.later.mock.calls[0][0]).toBe(30_000);
    p.later.mock.calls[0][1]();
    expect(p.post).toHaveBeenCalledTimes(2);
  });

  it("does not retry a payment that cannot move, a failed request or a bad wait", async () => {
    for (const first of [
      { read: false },
      null,
      new Error("offline"),
      { read: false, retryAfterMs: -1 },
    ]) {
      const p = ports([first as SyncAnswer]);
      await syncAfterAction(p);
      expect(p.post).toHaveBeenCalledTimes(1);
      expect(p.sleep).not.toHaveBeenCalled();
      expect(p.later).not.toHaveBeenCalled();
    }
  });
});
