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
import { readJson, SwapStorageError, writeJson } from "@/lib/lightning/store";

/** `SWAP_LOCKUP_CONTRACT_KIND` of `@arkade-os/swap`, which must not be loaded for this. */
const LOCKUP_KIND = "rfq-swap-lockup";

const isLockup = (row: unknown): row is Contract => {
  const { type, script, address, params, metadata } = (row ?? {}) as Partial<Contract>;
  const texts = [type, script, address].every((text) => typeof text === "string");
  return texts && typeof params === "object" && params !== null && metadata?.kind === LOCKUP_KIND;
};

/**
 * The contract store of a receipt key's wallet: in memory, except the covenants of its swaps. They hold
 * no key and no preimage. A covenant that cannot be stored is refused, and the swap with it, before its
 * invoice is shown or anything is sent. `clear` and `deleteContract` leave the stored ones alone, on
 * purpose: a swap may be open, also in another tab.
 */
export class SwapContractRepository extends InMemoryContractRepository {
  private readonly key: string;

  constructor(
    paymentId: string,
    private readonly storage: CheckoutStorage | null = defaultCheckoutStorage()
  ) {
    super();
    this.key = `ln:${paymentId}:contracts`;
  }

  /** Whatever is stored, also what is no covenant. Throws when it is not a list. */
  private read(): unknown[] {
    const rows = readJson(this.key, this.storage) ?? [];
    if (!Array.isArray(rows)) throw new SwapStorageError();
    return rows;
  }

  /** Reads the storage every time: another tab may have added a swap. Never fails because of it. */
  async getContractsPage(filter: ContractFilter | undefined, page: PageRequest) {
    let rows: unknown[] = [];
    try {
      rows = this.read();
    } catch {
      // The wallet works without its swaps.
    }
    for (const row of rows.filter(isLockup)) await super.saveContract(row);
    return super.getContractsPage(filter, page);
  }

  async saveContract(contract: Contract) {
    if (contract.metadata?.kind === LOCKUP_KIND) {
      const others = this.read().filter((row) => !isLockup(row) || row.script !== contract.script);
      writeJson(this.key, this.storage, [...others, contract]);
    }
    await super.saveContract(contract);
  }
}
