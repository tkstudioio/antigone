import { ArkAddress, networks } from "@arkade-os/sdk";
import { hex } from "@scure/base";
import { config } from "@/lib/config";

type NetworkName = keyof typeof networks;

/**
 * True when `value` decodes as an Arkade address (bech32m, version 0) whose prefix belongs to
 * `network` (`tark` for mutinynet, `ark` for mainnet). Onchain addresses and garbage are rejected.
 */
export function isArkadeAddress(value: string, network: NetworkName = config.network): boolean {
  try {
    return ArkAddress.decode(value).hrp === networks[network].hrp;
  } catch {
    return false;
  }
}

/** Hex output script (`pkScript`) the SDK derives for an Arkade address. Throws on a bad address. */
export function addressToScript(address: string): string {
  return hex.encode(ArkAddress.decode(address).pkScript);
}
