// The covenants a payment's Lightning swaps are locked in, under `ln:<paymentId>:contracts` in
// localStorage, beside the swap records (`store.ts`). The swap package writes a covenant only to the
// wallet's contract store and cannot rebuild it: a client over a record without it follows nothing.
import {
  InMemoryContractRepository,
  type Contract,
  type ContractFilter,
  type PageRequest,
} from "@arkade-os/sdk";

import { defaultCheckoutStorage, type CheckoutStorage } from "@/lib/checkout-key";
import { readSwapRecords } from "@/lib/lightning/store";

/** `SWAP_LOCKUP_CONTRACT_KIND` of `@arkade-os/swap`, which must not be loaded for this. */
const LOCKUP_KIND = "rfq-swap-lockup";

const storageKey = (paymentId: string) => `ln:${paymentId}:contracts`;

/** Throws when the storage is unavailable or unreadable: a write must never start from a guess. */
function load(paymentId: string, storage: CheckoutStorage | null): Contract[] {
  if (!storage) throw new Error("This browser has no storage for the Lightning swap");
  const raw = storage.getItem(storageKey(paymentId));
  return raw ? (JSON.parse(raw) as Contract[]) : [];
}

function loadOrNone(paymentId: string, storage: CheckoutStorage | null): Contract[] {
  try {
    return load(paymentId, storage);
  } catch {
    return [];
  }
}

/**
 * The contract store of a receipt key's wallet: in memory, except the covenants of its swaps. They hold
 * no key and no preimage. A covenant that cannot be stored is refused, and the swap with it, before its
 * invoice is shown or anything is sent. Nothing deletes them, like the records they belong to.
 */
export class SwapContractRepository extends InMemoryContractRepository {
  private readonly restored: Promise<unknown>;

  constructor(
    private readonly paymentId: string,
    private readonly storage: CheckoutStorage | null = defaultCheckoutStorage()
  ) {
    super();
    this.restored = Promise.all(
      loadOrNone(paymentId, storage).map((contract) => super.saveContract(contract))
    );
  }

  /** Read, change and write back in one synchronous step; a failed write throws. */
  private update(change: (contracts: Contract[]) => Contract[]) {
    const contracts = change(load(this.paymentId, this.storage));
    this.storage!.setItem(storageKey(this.paymentId), JSON.stringify(contracts));
  }

  async getContractsPage(filter: ContractFilter | undefined, page: PageRequest) {
    await this.restored;
    return super.getContractsPage(filter, page);
  }

  async saveContract(contract: Contract) {
    await this.restored;
    if (contract.metadata?.kind === LOCKUP_KIND) {
      this.update((stored) => [...stored.filter((c) => c.script !== contract.script), contract]);
    }
    await super.saveContract(contract);
  }
}

const ENDED = ["settled", "refunded", "failed"];

/**
 * The unfinished swaps of `storeId` whose covenant this browser does not have (made before covenants
 * were kept): nothing can follow them, so nobody here knows how they ended. Ids as in `Swap.id`.
 */
export function lostSwaps(
  storeId: string,
  paymentId: string,
  storage: CheckoutStorage | null = defaultCheckoutStorage()
): ReadonlySet<string> {
  const kept = new Set(loadOrNone(paymentId, storage).map((contract) => contract.script));
  return new Set(
    readSwapRecords(storeId, storage).flatMap((record) =>
      record.family === "rfq" &&
      !ENDED.includes(record.state) &&
      !record.fundingNotSubmitted &&
      !kept.has(record.lockupPkScript)
        ? [`rfq:${record.id}`]
        : []
    )
  );
}
