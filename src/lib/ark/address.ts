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

/** Hex output script (`pkScript`) the SDK derives for an Arkade address. Throws on a bad address. */
export function addressToScript(address: string): string {
  return hex.encode(ArkAddress.decode(address).pkScript);
}
