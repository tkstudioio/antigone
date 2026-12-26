/**
 * `load` run at most once per `ttlMs` in this instance: callers share the pending read and then its
 * value. A failure is not kept.
 */
export function memoize<T>(load: () => Promise<T>, ttlMs: number): () => Promise<T> {
  let entry: { value: Promise<T>; expiresAt: number } | null = null;
  return () => {
    if (entry && entry.expiresAt > Date.now()) return entry.value;
    const value = load();
    const mine = { value, expiresAt: Date.now() + ttlMs };
    entry = mine;
    value.catch(() => {
      if (entry === mine) entry = null;
    });
    return value;
  };
}
