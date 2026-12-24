/** Runs `run` alone across the tabs of this browser, where it has Web Locks. */
export async function withLock<T>(name: string, run: () => Promise<T>): Promise<T> {
  const locks = globalThis.navigator?.locks;
  return locks ? await locks.request(name, run) : run();
}
