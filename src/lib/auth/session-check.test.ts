import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { readSession, SESSION_RETRY_MS, settleSession, type SessionState } from "./session-check";

describe("readSession", () => {
  const answer = (body: string, status = 200) =>
    readSession((async () => new Response(body, { status })) as typeof fetch);

  it("tells a signed-out browser from one it knows nothing about", async () => {
    expect(await answer("{}")).toBe("signed-out");
    expect(await answer("null")).toBe("signed-out");
    expect(await answer('{"user":{"pubkey":"02aa"},"expires":"x"}')).toBe("signed-in");
    expect(await answer("{}", 500)).toBe("unknown");
    expect(await answer("<html>Wi-Fi login</html>")).toBe("unknown");
    expect(await answer('{"message":"error"}')).toBe("unknown");
    const offline = (async () => {
      throw new TypeError("Failed to fetch");
    }) as unknown as typeof fetch;
    expect(await readSession(offline)).toBe("unknown");
  });
});

describe("settleSession", () => {
  let target: EventTarget;
  const onSignedOut = vi.fn();
  const onSignedIn = vi.fn();
  const read = vi.fn<() => Promise<SessionState>>();
  let stop: () => void;
  const start = () => (stop = settleSession({ onSignedOut, onSignedIn, read, target }));
  const settle = () => vi.advanceTimersByTimeAsync(0);

  beforeEach(() => {
    vi.useFakeTimers();
    vi.resetAllMocks();
    target = new EventTarget();
  });
  afterEach(() => {
    stop();
    vi.useRealTimers();
  });

  it("locks when the server says signed out, once", async () => {
    read.mockResolvedValue("signed-out");
    start();
    await settle();
    expect(onSignedOut).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(SESSION_RETRY_MS * 3);
    expect(read).toHaveBeenCalledOnce();
  });

  it.each(["online", "focus"])("keeps the key on a failure and asks again on %s", async (type) => {
    read.mockResolvedValueOnce("unknown").mockResolvedValueOnce("signed-in");
    start();
    await settle();
    expect(onSignedOut).not.toHaveBeenCalled();
    target.dispatchEvent(new Event(type));
    await settle();
    expect(onSignedIn).toHaveBeenCalledOnce();
    expect(onSignedOut).not.toHaveBeenCalled();
  });

  it("asks again by itself", async () => {
    read.mockResolvedValue("unknown");
    start();
    await settle();
    await vi.advanceTimersByTimeAsync(SESSION_RETRY_MS);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("ignores an answer that comes after it was stopped", async () => {
    read.mockResolvedValue("signed-out");
    start();
    stop();
    await settle();
    expect(onSignedOut).not.toHaveBeenCalled();
  });
});
