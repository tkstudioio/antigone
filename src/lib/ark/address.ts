import { ArkAddress, networks } from "@arkade-os/sdk";
import { hex } from "@scure/base";
import { config } from "@/lib/config";

type NetworkName = keyof typeof networks;

/**
 * True when `value` decodes as an Arkade address (bech32m) with version 0 and a prefix that belongs
 * to `network` (`tark` for mutinynet, `ark` for mainnet). Other versions, onchain addresses and
 * garbage are rejected.
 */
export function isArkadeAddress(value: string, network: NetworkName = config.network): boolean {
  try {
    const decoded = ArkAddress.decode(value);
    return decoded.version === 0 && decoded.hrp === networks[network].hrp;
  } catch {
    return false;
  }
}

/**
 * True when `address` is an Arkade address of `network` whose operator (server) key is the x-only
 * part of `signerPubkey` (33-byte compressed hex, as `getOperatorInfo` returns it). Only such an
 * address can be spent through this operator: a payout or fee address bound to another operator
 * would not be usable here.
 */
export function isOnOperator(
  address: string,
  signerPubkey: string,
  network: NetworkName = config.network
): boolean {
  try {
    if (!isArkadeAddress(address, network)) return false;
    const server = hex.encode(ArkAddress.decode(address).serverPubKey);
    return server === signerPubkey.toLowerCase().slice(2) && signerPubkey.length === 66;
  } catch {
    return false;
  }
}

/** Hex output script (`pkScript`) the SDK derives for an Arkade address. Throws on a bad address. */
export function addressToScript(address: string): string {
  return hex.encode(ArkAddress.decode(address).pkScript);
}
