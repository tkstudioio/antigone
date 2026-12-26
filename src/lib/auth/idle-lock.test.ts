import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { IDLE_LOCK_MS, startIdleLock } from "./idle-lock";

describe("startIdleLock", () => {
  let target: EventTarget;
  let onLock: ReturnType<typeof vi.fn<() => void>>;
  let stop: () => void;

  beforeEach(() => {
    vi.useFakeTimers();
    target = new EventTarget();
    onLock = vi.fn<() => void>();
    stop = startIdleLock({ onLock, target });
  });
  afterEach(() => {
    stop();
    vi.useRealTimers();
  });

  it("defaults to 15 minutes", () => {
    expect(IDLE_LOCK_MS).toBe(15 * 60_000);
  });

  it("locks once after the idle period", () => {
    vi.advanceTimersByTime(IDLE_LOCK_MS - 1);
    expect(onLock).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onLock).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(IDLE_LOCK_MS * 3);
    expect(onLock).toHaveBeenCalledOnce();
  });

  it.each(["pointerdown", "pointermove", "keydown", "wheel", "touchstart"])(
    "%s counts as activity",
    (type) => {
      vi.advanceTimersByTime(IDLE_LOCK_MS - 1000);
      target.dispatchEvent(new Event(type));
      vi.advanceTimersByTime(IDLE_LOCK_MS - 1);
      expect(onLock).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(onLock).toHaveBeenCalledOnce();
    }
  );

  it("coming back to the tab is not activity", () => {
    vi.advanceTimersByTime(IDLE_LOCK_MS - 1000);
    target.dispatchEvent(new Event("visibilitychange"));
    vi.advanceTimersByTime(1000);
    expect(onLock).toHaveBeenCalledOnce();
  });

  // A sleeping computer runs no timers: the clock jumps and the timer is still pending.
  it.each(["pointermove", "keydown", "visibilitychange", "focus"])(
    "locks on the first %s after a sleep longer than the period",
    (type) => {
      vi.setSystemTime(Date.now() + IDLE_LOCK_MS + 1);
      target.dispatchEvent(new Event(type));
      expect(onLock).toHaveBeenCalledOnce();
    }
  );

  it("does nothing once stopped", () => {
    stop();
    vi.advanceTimersByTime(IDLE_LOCK_MS * 2);
    target.dispatchEvent(new Event("keydown"));
    expect(onLock).not.toHaveBeenCalled();
  });
});
