import type { UnlockedAccount } from "@/types/account";

/**
 * Cache of the unlocked account in `sessionStorage`. The derived `privateKey` lives here only
 * for the lifetime of the tab (cleared when it closes, never sent to the server), so reloads and
 * navigation do not require re-entering the passphrase. The unlock dialog stays as the fallback
 * when this cache is empty.
 */
const SESSION_ACCOUNT_KEY = "unlocked-account";

function isUnlockedAccount(value: unknown): value is UnlockedAccount {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.username === "string" &&
    typeof candidate.pubkey === "string" &&
    typeof candidate.privateKey === "string"
  );
}

/** Reads the unlocked account from the tab cache. On missing/corrupt data it clears and returns `null`. */
export function readUnlockedAccount(): UnlockedAccount | null {
  if (typeof window === "undefined") return null;

  const raw = window.sessionStorage.getItem(SESSION_ACCOUNT_KEY);
  if (!raw) return null;

  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isUnlockedAccount(parsed)) {
      clearUnlockedAccount();
      return null;
    }
    return parsed;
  } catch {
    clearUnlockedAccount();
    return null;
  }
}

export function writeUnlockedAccount(account: UnlockedAccount): void {
  if (typeof window === "undefined") return;
  window.sessionStorage.setItem(SESSION_ACCOUNT_KEY, JSON.stringify(account));
}

export function clearUnlockedAccount(): void {
  if (typeof window === "undefined") return;
  window.sessionStorage.removeItem(SESSION_ACCOUNT_KEY);
}
