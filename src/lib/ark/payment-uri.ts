/**
 * What a Send destination can be. Ported from Antigone (`parseBIP21Address`), minus Lightning,
 * which this wallet does not support.
 */
export type ParsedDestination = {
  type: "ark" | "bip21" | "onchain";
  onchainAddress?: string;
  arkAddress?: string;
  /** Sats, from a BIP21 `amount` (BTC) parameter. */
  amount?: number;
};

const ARK_PREFIXES = ["tark1", "ark1"];
const ONCHAIN_PREFIXES = ["bc1", "tb1", "bcrt1"];

/** QR encoders often upper-case the whole payload; the parser expects lower case. */
export function normalizeScanned(text: string): string {
  const trimmed = text.trim();
  if (trimmed === trimmed.toUpperCase()) return trimmed.toLowerCase();
  return trimmed.replace(/^bitcoin:/i, "bitcoin:");
}

export function parseDestination(input: string): ParsedDestination | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  // BIP21, extended with Ark: bitcoin:<address>?ark=<arkAddress>&amount=<btc>
  if (trimmed.startsWith("bitcoin:")) {
    const rest = trimmed.slice("bitcoin:".length);
    const q = rest.indexOf("?");
    const onchainAddress = (q >= 0 ? rest.slice(0, q) : rest) || undefined;
    const params = new URLSearchParams(q >= 0 ? rest.slice(q + 1) : "");
    const arkAddress = params.get("ark") ?? undefined;
    if (!onchainAddress && !arkAddress) return null;
    const btc = params.get("amount");
    const sats = btc ? Math.round(Number(btc) * 1e8) : undefined;
    const amount = sats !== undefined && Number.isSafeInteger(sats) && sats > 0 ? sats : undefined;
    return { type: "bip21", onchainAddress, arkAddress, amount };
  }
  if (ARK_PREFIXES.some((p) => trimmed.startsWith(p))) return { type: "ark", arkAddress: trimmed };
  if (ONCHAIN_PREFIXES.some((p) => trimmed.startsWith(p))) {
    return { type: "onchain", onchainAddress: trimmed };
  }
  return null;
}
