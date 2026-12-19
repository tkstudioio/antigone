import { satsToBtc } from "@/lib/utils";

/** Which address the Receive QR carries. */
export type ReceiveMode =
  /** A BIP21 URI with both addresses: any Bitcoin or Arkade wallet picks the one it can pay. */
  | "any"
  /** The Arkade address: instant, off-chain. */
  | "instant"
  /** The on-chain (boarding) address: arrives after network confirmation. */
  | "bitcoin";

export const RECEIVE_MODE_LABELS: Record<ReceiveMode, string> = {
  any: "Any wallet",
  instant: "Instant",
  bitcoin: "Bitcoin network",
};

/** The text behind the QR and the copy button: an address, or a BIP21 URI when it adds something. */
export function receiveValue(
  mode: ReceiveMode,
  addresses: { offchainAddress: string; boardingAddress: string },
  sats?: number
): string {
  const amount = sats && sats > 0 ? satsToBtc(sats) : undefined;
  const { offchainAddress: ark, boardingAddress: chain } = addresses;
  if (mode === "instant") {
    return amount ? `bitcoin:?ark=${ark}&amount=${amount}` : ark;
  }
  if (mode === "bitcoin") {
    return amount ? `bitcoin:${chain}?amount=${amount}` : chain;
  }
  return `bitcoin:${chain}?ark=${ark}${amount ? `&amount=${amount}` : ""}`;
}
