import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/** Formats an integer satoshi amount as "1,234 sats". */
export function formatPrice(sats: number): string {
  return `${Intl.NumberFormat("en-US").format(sats)} sats`;
}

export function toXOnly(pubkey: Uint8Array): Uint8Array {
  return pubkey.length === 33 ? pubkey.slice(1) : pubkey;
}
