// Who runs an account's swap client when several tabs are open. Nothing here loads the swap package.

type Disposable = { [Symbol.asyncDispose](): Promise<void> };
type Locks = Pick<LockManager, "request">;

/** How long to wait before reopening a client that could not open. */
export const SESSION_RETRY_MS = 30_000;

export type LightningSession<C> = {
  /** The running client; takes the lead from another tab when this one does not have it. */
  client(): Promise<C>;
  /** Closes the client and opens a new one, which reads every stored swap again. */
  restart(): Promise<void>;
  /** Terminal: closes the client and lets another tab lead. */
  stop(): Promise<void>;
};

const noop = () => {};

/**
 * One swap client per account across the tabs of this browser: the tab holding the Web Lock `name`
 * runs it, the others wait and take over when that tab closes. Without Web Locks every tab runs its
 * own (the storage still funds a swap only once).
 */
export function startLightningSession<C extends Disposable>({
  name,
  open,
  onError,
  locks = globalThis.navigator?.locks,
}: {
  name: string;
  open(): Promise<C>;
  /** The last failure to open the client, or null once it is open. */
  onError(message: string | null): void;
  locks?: Locks;
}): LightningSession<C> {
  const abort = new AbortController();
  let stopped = false;
  let leading = false;
  let waiting = false;
  let release = noop;
  let current: Promise<C> | null = null;
  let retry: ReturnType<typeof setTimeout> | undefined;

  function openClient(): Promise<C> {
    if (current) return current;
    clearTimeout(retry);
    const opening = open();
    current = opening;
    opening.then(
      () => current === opening && onError(null),
      (error: unknown) => {
        if (current !== opening) return;
        current = null;
        onError(error instanceof Error ? error.message : String(error));
        retry = setTimeout(() => void openClient().catch(noop), SESSION_RETRY_MS);
      }
    );
    return opening;
  }

  async function closeClient() {
    clearTimeout(retry);
    const closing = current;
    current = null;
    await closing?.then((client) => client[Symbol.asyncDispose]()).catch(noop);
  }

  /** Resolves once this tab leads. `steal` takes the lock from the tab that has it. */
  function lead(steal: boolean): Promise<void> {
    return new Promise((resolve, reject) => {
      if (!locks) {
        leading = true;
        return resolve();
      }
      if (!steal) waiting = true;
      locks
        .request(name, steal ? { steal: true } : { signal: abort.signal }, async () => {
          if (!steal) waiting = false;
          if (stopped) return resolve();
          leading = true;
          const held = new Promise<void>((done) => (release = done));
          resolve();
          await held;
        })
        .catch(() => {
          // Another tab took the lead, or the session stopped while waiting.
          if (!steal) waiting = false;
          release();
          leading = false;
          void closeClient();
          reject(new Error("Lightning is in use in another tab"));
          if (!stopped && !waiting) follow();
        });
    });
  }

  function follow() {
    lead(false).then(openClient).catch(noop);
  }

  follow();

  return {
    async client() {
      if (!stopped && !leading) await lead(true);
      if (stopped) throw new Error("The wallet is locked");
      return openClient();
    },
    async restart() {
      await closeClient();
      if (!stopped && leading) await openClient();
    },
    async stop() {
      stopped = true;
      abort.abort();
      await closeClient();
      leading = false;
      release();
    },
  };
}
