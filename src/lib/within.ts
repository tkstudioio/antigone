/**
 * `promise`, or `fallback()` when it has not settled after `ms`. The promise is not cancelled: it
 * goes on in the background and its late result (or error) is ignored.
 */
export async function within<T>(promise: Promise<T>, ms: number, fallback: () => T): Promise<T> {
  promise.catch(() => {});
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback()), Math.max(0, ms));
  });
  try {
    return await Promise.race([promise, late]);
  } finally {
    clearTimeout(timer);
  }
}
