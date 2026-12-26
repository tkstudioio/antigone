import { backend } from "@/lib/backend";
import { syncAfterAction, type SyncAnswer } from "@/lib/sync-now";

/**
 * After an action of this browser on a payment's coin: ask the gateway to read it now, asking again
 * when the answer came from the stored status (`syncAfterAction`). Errors are ignored: the next tick
 * reads the coin anyway.
 */
export function syncPaymentNow(id: string): Promise<void> {
  return syncAfterAction({
    post: async () => (await backend.post<SyncAnswer>(`/pay/${id}/sync`)).data,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    later: (ms, task) => void setTimeout(task, ms),
  });
}
