/** What `POST /api/pay/<id>/sync` answers (the fields this module reads). */
export type SyncAnswer = { read?: boolean; retryAfterMs?: number };

/** Retries after a sync that was answered from the stored status. */
export const SYNC_RETRIES = 2;
/** A wait longer than this is not made in the foreground: the caller refetches and one retry runs later. */
export const SYNC_FOREGROUND_WAIT_MS = 5_000;

type Ports = {
  /** Posts the sync; null when the request failed. */
  post: () => Promise<SyncAnswer | null>;
  sleep: (ms: number) => Promise<void>;
  /** Runs `task` later without making the caller wait. */
  later: (ms: number, task: () => void) => void;
};

/**
 * Asks the gateway to read a payment's coins now, after an action of this browser. The gateway reads a
 * payment at most once every few seconds: an answer with `read: false` came from the stored status, so
 * the spend just made is not in it. With a `retryAfterMs` the sync is asked again after that wait, up to
 * `SYNC_RETRIES` times; a long wait is left to one background retry so the page can refetch at once.
 * `read: false` without a wait means the payment cannot move: nothing is retried. Never throws.
 */
export async function syncAfterAction(ports: Ports): Promise<void> {
  for (let attempt = 0; attempt <= SYNC_RETRIES; attempt++) {
    const answer = await ports.post().catch(() => null);
    if (!answer || answer.read !== false) return;
    const wait = answer.retryAfterMs;
    if (typeof wait !== "number" || !Number.isFinite(wait) || wait < 0) return;
    if (attempt === SYNC_RETRIES) return;
    if (wait > SYNC_FOREGROUND_WAIT_MS) {
      ports.later(wait, () => void ports.post().catch(() => null));
      return;
    }
    await ports.sleep(wait);
  }
}
