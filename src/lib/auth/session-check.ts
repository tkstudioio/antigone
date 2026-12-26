export type SessionState = "signed-in" | "signed-out" | "unknown";

/** How long to wait before asking again when nothing else (network, focus) triggers it. */
export const SESSION_RETRY_MS = 10_000;

/**
 * Asks the server whether this browser is signed in. NextAuth's client reports a failed request as
 * "no session"; here only a 200 with an empty session means signed out.
 */
export async function readSession(fetchImpl: typeof fetch = fetch): Promise<SessionState> {
  try {
    const response = await fetchImpl("/api/auth/session", { cache: "no-store" });
    if (!response.ok) return "unknown";
    const body: unknown = await response.json();
    if (body === null) return "signed-out";
    if (typeof body !== "object") return "unknown";
    if ("user" in body && body.user) return "signed-in";
    return Object.keys(body).length === 0 ? "signed-out" : "unknown";
  } catch {
    return "unknown"; // offline, or a page that is not ours (a captive portal)
  }
}

/**
 * Settles what an "unauthenticated" status really is. Asks now, then on `online`, `focus` and every
 * `SESSION_RETRY_MS`, until the server says signed out or the caller stops it.
 */
export function settleSession({
  onSignedOut,
  onSignedIn,
  read = readSession,
  target = window,
}: {
  onSignedOut: () => void;
  /** May be called again while the caller's status has not caught up. */
  onSignedIn: () => void;
  read?: () => Promise<SessionState>;
  target?: EventTarget;
}): () => void {
  let stopped = false;
  let asking = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const stop = () => {
    stopped = true;
    clearTimeout(timer);
    target.removeEventListener("online", ask);
    target.removeEventListener("focus", ask);
  };

  async function ask() {
    if (asking) return;
    asking = true;
    clearTimeout(timer);
    const state = await read();
    asking = false;
    if (stopped) return;
    if (state === "signed-out") {
      stop();
      return onSignedOut();
    }
    timer = setTimeout(ask, SESSION_RETRY_MS);
    if (state === "signed-in") onSignedIn();
  }

  target.addEventListener("online", ask);
  target.addEventListener("focus", ask);
  void ask();
  return stop;
}

/**
 * Makes NextAuth's provider read the session again. Once its session is null it ignores refocus and
 * `update()`; the message another tab sends through `localStorage` is the one thing it still obeys.
 */
export function refreshNextAuthSession() {
  window.dispatchEvent(
    new StorageEvent("storage", {
      key: "nextauth.message",
      newValue: JSON.stringify({ event: "session", data: { trigger: "getSession" } }),
    })
  );
}
