/** Without any user activity for this long, the unlocked key is dropped from memory. */
export const IDLE_LOCK_MS = 15 * 60_000;

const ACTIVITY_EVENTS = ["pointerdown", "pointermove", "keydown", "wheel", "touchstart"] as const;
/** The tab is looked at again: not activity, but the moment to notice that the time has passed. */
const WAKE_EVENTS = ["visibilitychange", "focus"] as const;

/**
 * Calls `onLock` once after `timeoutMs` without activity on `target`; returns the function that
 * stops watching. Timers do not run while a computer sleeps, so every event compares the clock
 * first: the mouse movement that wakes the computer locks, it does not extend the session.
 */
export function startIdleLock({
  onLock,
  timeoutMs = IDLE_LOCK_MS,
  target = window,
}: {
  onLock: () => void;
  timeoutMs?: number;
  target?: EventTarget;
}): () => void {
  let lastActivity = Date.now();
  let timer: ReturnType<typeof setTimeout>;

  const stop = () => {
    clearTimeout(timer);
    for (const type of ACTIVITY_EVENTS)
      target.removeEventListener(type, onActivity, { capture: true });
    for (const type of WAKE_EVENTS) target.removeEventListener(type, check, { capture: true });
  };

  /** Locks when the time is up, else waits for what is left. True when it locked. */
  function check(): boolean {
    clearTimeout(timer);
    const left = lastActivity + timeoutMs - Date.now();
    if (left <= 0) {
      stop();
      onLock();
      return true;
    }
    timer = setTimeout(check, left);
    return false;
  }

  function onActivity() {
    // The pending timer is left alone (these events are frequent): it re-arms for the time left.
    if (Date.now() - lastActivity >= timeoutMs) check();
    else lastActivity = Date.now();
  }

  for (const type of ACTIVITY_EVENTS) {
    target.addEventListener(type, onActivity, { capture: true, passive: true });
  }
  // `visibilitychange` fires on the document and bubbles to the window.
  for (const type of WAKE_EVENTS) target.addEventListener(type, check, { capture: true });
  check();
  return stop;
}
