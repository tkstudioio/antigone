// The only module that loads `@arkade-os/swap` (and with it Nostr): import it with `import()`.
import type { Wallet } from "@arkade-os/sdk";
import {
  createSwapClient,
  DiscoverySnapshotUnavailable,
  MaxFeeExceeded,
  SolverRoutesUnavailable,
  SwapRefusal,
  UnsupportedRoute,
  type SwapClient,
} from "@arkade-os/swap";

import { LN_REGISTRY_URL } from "@/lib/lightning/config";
import { maxLightningFee } from "@/lib/lightning/guards";
import { LightningRefused } from "@/lib/lightning/stage";
import { LocalSwapRepository } from "@/lib/lightning/store";

export type { SwapClient };

/** A client over this payment's stored swaps; `ready` resumes and claims the unfinished ones. */
export async function openLightningClient({
  wallet,
  paymentId,
}: {
  wallet: Wallet;
  paymentId: string;
}): Promise<SwapClient> {
  const client = createSwapClient({
    wallet,
    repository: new LocalSwapRepository(paymentId),
    discovery: LN_REGISTRY_URL ? { registryUrl: LN_REGISTRY_URL } : undefined,
  });
  try {
    await client.ready;
  } catch (error) {
    await client[Symbol.asyncDispose]().catch(() => {});
    throw error;
  }
  return client;
}

function refusalOf(error: unknown): unknown {
  if (error instanceof MaxFeeExceeded) return new LightningRefused("fee");
  const unavailable = [
    UnsupportedRoute,
    SolverRoutesUnavailable,
    DiscoverySnapshotUnavailable,
    SwapRefusal,
  ].some((kind) => error instanceof kind);
  return unavailable ? new LightningRefused("unavailable") : error;
}

/** The solver's price for receiving exactly `amount`. Creates nothing. */
export async function quoteLightning(client: SwapClient, amount: number) {
  const quote = await client
    .quote({ via: "lightning", amount: BigInt(amount), amountOn: "take" })
    .catch((error) => Promise.reject(refusalOf(error)));
  if (quote.take.amount !== BigInt(amount)) throw new LightningRefused("unavailable");
  const feeSats = Number(quote.fee.amount);
  if (!(feeSats <= maxLightningFee(amount))) throw new LightningRefused("fee");
  return { feeSats, invoiceSats: Number(quote.give.amount), feeAsset: quote.fee.asset };
}

/** Creates the swap: it is stored before the invoice comes back. */
export async function createInvoice(client: SwapClient, amount: number) {
  // The ceiling must name the fee's asset, which depends on the network: ask for a quote.
  const { feeAsset } = await quoteLightning(client, amount);
  return client
    .receive({
      via: "lightning",
      amount: BigInt(amount),
      maxFee: { amount: BigInt(maxLightningFee(amount)), asset: feeAsset },
    })
    .catch((error) => Promise.reject(refusalOf(error)));
}
