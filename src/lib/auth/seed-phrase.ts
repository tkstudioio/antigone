import { validateMnemonic } from "@/lib/utils";

/** Allowed BIP39 lengths. */
const WORD_COUNTS = [12, 15, 18, 21, 24];

/** Lowercase, single-spaced words: what pasted or hand-typed input is reduced to before use. */
export function normalizeMnemonic(input: string): string {
  return input.trim().toLowerCase().split(/\s+/).filter(Boolean).join(" ");
}

/**
 * User-facing problem with a typed seed phrase, or null when it is valid: checks the word count
 * first (the commonest slip), then the BIP39 wordlist and checksum.
 */
export function seedPhraseProblem(input: string): string | null {
  const normalized = normalizeMnemonic(input);
  if (!normalized) return "Enter your seed phrase";
  const count = normalized.split(" ").length;
  if (!WORD_COUNTS.includes(count)) {
    return count < 12
      ? `A seed phrase has 12 words: you entered ${count}`
      : `A seed phrase has 12 or 24 words: you entered ${count}`;
  }
  if (!validateMnemonic(normalized)) {
    return "These words are not a valid seed phrase. Check the spelling and the order.";
  }
  return null;
}
