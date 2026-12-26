/**
 * The last dispute-chat message this browser saw, per payment (`localStorage`): only the hash of its
 * signed action, never its content. The hash chain cannot show that the LAST messages were dropped;
 * remembering one lets the next session notice when it is gone (docs/crypto/chat.md).
 *
 * Every storage access is wrapped in try/catch: without storage the check is simply not made.
 */

const PREFIX = "antigone-pay:chat-last-seen:v1:";
const HASH = /^[0-9a-f]{64}$/;

type LastSeenStorage = Pick<Storage, "getItem" | "setItem">;

function defaultStorage(): LastSeenStorage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** The remembered hash, or null when there is none (or it is not a hash). */
export function readLastSeen(
  paymentId: string,
  storage: LastSeenStorage | null = defaultStorage()
): string | null {
  try {
    const value = storage?.getItem(PREFIX + paymentId);
    return value && HASH.test(value) ? value : null;
  } catch {
    return null;
  }
}

export function writeLastSeen(
  paymentId: string,
  hash: string,
  storage: LastSeenStorage | null = defaultStorage()
): void {
  try {
    storage?.setItem(PREFIX + paymentId, hash);
  } catch {
    // Storage full or blocked: the rollback check is best effort.
  }
}
