// The only module that loads `@arkade-os/swap` (and with it Nostr): import it with `import()`.
import { collectPages, type PageRequest, type Wallet } from "@arkade-os/sdk";
import {
  createSwapClient,
  DiscoverySnapshotUnavailable,
  IndexedDbAssetSwapRepository,
  InsufficientFunds,
  LockupRegistrationFailed,
  MaxFeeExceeded,
  QuoteExpired,
  SolverRoutesUnavailable,
  SwapRefusal,
  UnsupportedRoute,
  type AssetSwapRepository,
  type Quote,
  type SwapClient,
} from "@arkade-os/swap";

import { LN_REGISTRY_URL } from "@/lib/lightning/config";
import { invoiceSats, maxLightningFee } from "@/lib/lightning/guards";
import { LightningSendError } from "@/lib/lightning/send";
import { LightningRefused } from "@/lib/lightning/stage";
import { LocalSwapRepository, SwapStorageError } from "@/lib/lightning/store";
import { toWalletSwap, walletLightningName, type WalletSwap } from "@/lib/lightning/wallet-swaps";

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
  return openClient(wallet, new LocalSwapRepository(paymentId));
}

/** One connection per account for the life of the page: the client and the wallet page share it. */
const walletRepositories = new Map<string, AssetSwapRepository>();

function walletRepository(pubkey: string): AssetSwapRepository {
  let repository = walletRepositories.get(pubkey);
  if (!repository) {
    repository = new IndexedDbAssetSwapRepository(walletLightningName(pubkey));
    walletRepositories.set(pubkey, repository);
  }
  return repository;
}

/** The client over the swaps of a signed-in account (IndexedDB, one database per account). */
export function openWalletLightningClient(wallet: Wallet, pubkey: string): Promise<SwapClient> {
  return openClient(wallet, walletRepository(pubkey));
}

/**
 * Every Lightning swap of the account, from storage: it works in a tab that does not run the client.
 * `client` adds what the running one already knows.
 */
export async function readWalletSwaps(
  pubkey: string,
  client: SwapClient | null
): Promise<WalletSwap[]> {
  const repository = walletRepository(pubkey);
  const records = await collectPages((page: PageRequest<string>) =>
    repository.getSwapRecordsPage(page)
  );
  // Best effort: the client can be closed by another tab taking over.
  const running = (await client?.swaps().catch(() => null)) ?? [];
  const live = new Map(running.map((swap) => [swap.id as string, swap.outcome]));
  const nowSec = Math.floor(Date.now() / 1000);
  return records.flatMap((record) => {
    if (record.family !== "rfq") return [];
    return toWalletSwap(record, nowSec, live.get(`rfq:${record.id}`)) ?? [];
  });
}

async function openClient(wallet: Wallet, repository: AssetSwapRepository): Promise<SwapClient> {
  const client = createSwapClient({
    wallet,
    repository,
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

/** For what fails before a swap exists: the package stores the covenant and the record first. */
function refusalOf(error: unknown): unknown {
  if (error instanceof MaxFeeExceeded) return new LightningRefused("fee");
  // The package wraps what its stores throw.
  for (let cause = error; cause instanceof Error; cause = cause.cause) {
    if (cause instanceof SwapStorageError) {
      return new Error(`${cause.message}, so nothing was started`, { cause });
    }
  }
  if (error instanceof LockupRegistrationFailed) {
    return new Error(
      "The Lightning payment could not be set up, so nothing was started. Try again.",
      {
        cause: error,
      }
    );
  }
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
