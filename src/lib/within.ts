/**
 * `promise`, or `fallback()` when it has not settled after `ms`. The promise is not cancelled: it
 * goes on in the background and its late result (or error) is ignored.
 */
export async function within<T>(promise: Promise<T>, ms: number, fallback: () => T): Promise<T> {
  promise.catch(() => {});
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<T>((resolve, reject) => {
    timer = setTimeout(
      () => {
        try {
          resolve(fallback());
        } catch (error) {
          reject(error);
        }
      },
      Math.max(0, ms)
    );
  });
  try {
    return await Promise.race([promise, late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * `promise`, or a rejection with the signal's reason as soon as `signal` aborts. For calls that take
 * no signal of their own: the call itself goes on in the background and its late result (or error)
 * is ignored.
 */
export async function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  promise.catch(() => {});
  let abort: (() => void) | undefined;
  const aborted = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
  });
  try {
    return await Promise.race([promise, aborted]);
  } finally {
    signal.removeEventListener("abort", abort!);
  }
}
