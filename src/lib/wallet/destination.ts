import { parseDestination } from "@/lib/ark/payment-uri";
import type { SendLogKind } from "@/lib/wallet/send-log";

/** What the send dialog knows about the accounts of this device. */
export type DestinationContext = {
  ownPubkey: string;
  /** This wallet's addresses (absent while the wallet is not ready). */
  ownAddresses: { offchain?: string; boarding?: string };
  /** Every account saved on this device (this one included) with its Arkade address. */
  accounts: { pubkey: string; username: string; address: string }[];
};

export type ResolvedDestination = {
  kind: Exclude<SendLogKind, "lightning">;
  /** The address the funds go to (of a BIP21 URI, the Arkade part unless `prefer` says otherwise). */
  address: string;
  /** `arkade`: an instant off-chain send. `onchain`: a collaborative exit, settled in a batch. */
  route: "arkade" | "onchain";
  /** For `self`: the account that owns the address (this account's own pubkey for its own). */
  toAccountPubkey?: string;
  toAccountName?: string;
  /** The destination is this wallet's own Arkade address: a send would move nothing. */
  pointless: boolean;
  /** Short, plain label for the chip under the destination field. */
  chip: string;
  /** How the transfer reads in the review and success states. */
  relation: string;
  /** Sats carried by a BIP21 URI. */
  uriAmount?: number;
};

/**
 * Classifies a typed or pasted destination; null when it is not a recognised address. A payment
 * request can carry both addresses: `prefer` picks the one to use when it is there.
 */
export function resolveDestination(
  input: string,
  context: DestinationContext,
  prefer: ResolvedDestination["route"] = "arkade"
): ResolvedDestination | null {
  const parsed = parseDestination(input);
  if (!parsed) return null;
  const onchain = !parsed.arkAddress || (prefer === "onchain" && !!parsed.onchainAddress);
  const route = onchain ? "onchain" : "arkade";
  const address = (onchain ? parsed.onchainAddress : parsed.arkAddress)!;
  const base = { address, route, uriAmount: parsed.amount } as const;

  if (context.ownAddresses.offchain === address) {
    return {
      ...base,
      kind: "self",
      toAccountPubkey: context.ownPubkey,
      pointless: true,
      chip: "Your own address",
      relation: "Between your wallets",
    };
  }
  if (context.ownAddresses.boarding === address) {
    return {
      ...base,
      kind: "self",
      toAccountPubkey: context.ownPubkey,
      pointless: false,
      chip: "Your own address · on-chain, arrives after confirmation",
      relation: "Between your wallets",
    };
  }
  const account = context.accounts.find((a) => a.address === address);
  if (account) {
    return {
      ...base,
      kind: "self",
      toAccountPubkey: account.pubkey,
      toAccountName: account.username,
      pointless: account.pubkey === context.ownPubkey,
      chip:
        account.pubkey === context.ownPubkey
          ? "Your own address"
          : `Your account ${account.username} on this device`,
      relation: "Between your wallets",
    };
  }
  if (route === "onchain") {
    return {
      ...base,
      kind: "onchain",
      pointless: false,
      chip: "Bitcoin address (on-chain) · arrives after confirmation",
      relation: "To a Bitcoin address",
    };
  }
  return {
    ...base,
    kind: "external",
    pointless: false,
    chip: "External wallet",
    relation: "To an external wallet",
  };
}
