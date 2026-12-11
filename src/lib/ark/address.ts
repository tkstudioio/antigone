import {
  ArkAddress,
  DefaultVtxo,
  networks,
  RestOperatorProvider,
  toXOnlySignerHex,
  type OperatorInfo,
} from "@arkade-os/sdk";
import { hex } from "@scure/base";
import { config } from "@/lib/config";

type NetworkName = keyof typeof networks;

/**
 * Arkade address controlled by the secp256k1 key `pubkeyHex` (compressed or x-only), using the
 * default VTXO script of the operator described by `info`: its signer key and its unilateral exit
 * delay. The same script the SDK uses for a single-key wallet, so funds sent to it are spendable
 * with that key. Pure: no network access.
 */
export function arkadeAddressForPubkey(
  pubkeyHex: string,
  info: Pick<OperatorInfo, "signerPubkey" | "unilateralExitDelay">,
  network: NetworkName = config.network
): string {
  const delay = info.unilateralExitDelay;
  // Same unit rule as the SDK's `delaySequence`: below 512 the value counts blocks, else seconds.
  const csvTimelock = { value: delay, type: delay < BigInt(512) ? "blocks" : "seconds" } as const;
  const serverPubKey = hex.decode(toXOnlySignerHex(info.signerPubkey));
  const script = new DefaultVtxo.Script({
    pubKey: hex.decode(toXOnlySignerHex(pubkeyHex)),
    serverPubKey,
    csvTimelock,
  });
  return script.address(networks[network].hrp, serverPubKey).encode();
}

/** Fetch the operator's info (signer key, exit delay) from `config.operatorUrl`. */
export function fetchOperatorInfo(): Promise<OperatorInfo> {
  return new RestOperatorProvider(config.operatorUrl).getInfo();
}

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
