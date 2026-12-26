/** Without any user activity for this long, the unlocked key is dropped from memory. */
export const IDLE_LOCK_MS = 15 * 60_000;
/**
 * The longest a hold defers the lock, from the last activity. It covers a Lightning invoice (about
 * 30 minutes) and a default payment link with its pay window.
 */
export const IDLE_HOLD_MAX_MS = 45 * 60_000;
/** Clocks are corrected by seconds all the time; only a bigger step back is suspicious. */
const CLOCK_STEP_MS = 60_000;

const ACTIVITY_EVENTS = ["pointerdown", "pointermove", "keydown", "wheel", "touchstart"] as const;
/** The tab is looked at again: not activity, but the moment to notice that the time has passed. */
const WAKE_EVENTS = ["visibilitychange", "focus"] as const;

const holds = new Set<{ untilMs: number }>();
let recheck: (() => void) | null = null;

/**
 * Defers the lock while the user is meant to wait hands off (an invoice, a payment QR on the
 * counter), until `untilMs` and never past `IDLE_HOLD_MAX_MS`. Returns the function that ends the
 * hold early. Locking or signing out drops every hold.
 */
export function holdIdleLock(untilMs: number): () => void {
  const hold = { untilMs };
  if (Number.isFinite(untilMs)) holds.add(hold);
  return () => {
    if (holds.delete(hold)) recheck?.();
  };
}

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
    holds.clear();
    recheck = null;
    for (const type of ACTIVITY_EVENTS) {
      target.removeEventListener(type, onActivity, { capture: true });
    }
    for (const type of WAKE_EVENTS) target.removeEventListener(type, check, { capture: true });
  };

  /** Milliseconds left; 0 or less when it is time to lock. */
  function left(): number {
    const now = Date.now();
    if (now < lastActivity - CLOCK_STEP_MS) return 0;
    const held = Math.max(0, ...[...holds].map((hold) => hold.untilMs));
    return (
      Math.max(lastActivity + timeoutMs, Math.min(held, lastActivity + IDLE_HOLD_MAX_MS)) - now
    );
  }

  /** Locks when the time is up, else waits for what is left. */
  function check() {
    clearTimeout(timer);
    const ms = left();
    if (ms <= 0) {
      stop();
      onLock();
    } else {
      timer = setTimeout(check, ms);
    }
  }

  function onActivity() {
    // The pending timer is left alone (these events are frequent): it re-arms for the time left.
    if (left() <= 0) check();
    else lastActivity = Date.now();
  }

  for (const type of ACTIVITY_EVENTS) {
    target.addEventListener(type, onActivity, { capture: true, passive: true });
  }
  // `visibilitychange` fires on the document and bubbles to the window.
  for (const type of WAKE_EVENTS) target.addEventListener(type, check, { capture: true });
  recheck = check;
  check();
  return stop;
}
