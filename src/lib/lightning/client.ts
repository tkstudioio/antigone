// The only module that loads `@arkade-os/swap` (and with it Nostr): import it with `import()`.
import type { Wallet } from "@arkade-os/sdk";
import {
  createSwapClient,
  DiscoverySnapshotUnavailable,
  InsufficientFunds,
  MaxFeeExceeded,
  QuoteExpired,
  SolverRoutesUnavailable,
  SwapRefusal,
  UnsupportedRoute,
  type Quote,
  type SwapClient,
} from "@arkade-os/swap";

import { LN_REGISTRY_URL } from "@/lib/lightning/config";
import { invoiceSats, maxLightningFee } from "@/lib/lightning/guards";
import { LightningSendError } from "@/lib/lightning/send";
import { LightningRefused } from "@/lib/lightning/stage";
import { LocalSwapRepository } from "@/lib/lightning/store";

export type { SwapClient };

/**
 * A client over the swaps stored under `ln:<paymentId>`; `ready` resumes the unfinished ones (it
 * claims a paid receive and takes back a send that never completed).
 */
export async function openLightningClient({
  wallet,
  paymentId,
}: {
  wallet: Wallet;
  /** The store id: a payment id, or `sendStoreId(paymentId)` for the sends. */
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

/** The solver's binding price for paying `bolt11` from the wallet. Creates nothing. */
export async function quoteSend(client: SwapClient, bolt11: string) {
  const sats = invoiceSats(bolt11);
  if (sats === null) throw new LightningSendError("The invoice must state an amount in whole sats");
  const quote = await client
    .quote({ to: bolt11 })
    .catch((error) => Promise.reject(refusalOf(error)));
  const feeSats = Number(quote.fee.amount);
  const giveSats = Number(quote.give.amount);
  // The recipient gets the invoice amount and the wallet pays exactly that plus the fee shown.
  if (quote.take.amount !== BigInt(sats) || giveSats !== sats + feeSats) {
    throw new LightningRefused("unavailable");
  }
  if (!(feeSats <= maxLightningFee(sats))) throw new LightningRefused("fee");
  return { quote, sats, feeSats, giveSats };
}

/** Pays at the quoted terms: the record is stored, then the wallet funds the swap. */
export async function acceptSend(client: SwapClient, quote: Quote): Promise<string> {
  try {
    return (await client.accept(quote)).id;
  } catch (error) {
    if (error instanceof QuoteExpired) {
      throw new LightningSendError("The price expired before you confirmed. Review it again.");
    }
    if (error instanceof InsufficientFunds) {
      throw new LightningSendError("The wallet no longer holds enough for this payment.");
    }
    throw refusalOf(error);
  }
}
