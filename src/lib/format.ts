/** Formats an integer satoshi amount as "1,234 sats". */
export function formatPrice(sats: number): string {
  return `${Intl.NumberFormat("en-US").format(sats)} sats`;
}
