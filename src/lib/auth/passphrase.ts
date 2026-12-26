/** For new passphrases only: an existing one is never checked, or its account would be lost. */
export const MIN_PASSPHRASE_LENGTH = 12;
const MIN_DISTINCT_CHARACTERS = 6;

/** Fragments every guessing list starts from; what is left without them must stand on its own. */
const COMMON =
  /pass(?:word|phrase)|qwert[yz](?:uiop)?|asdfgh(?:jkl)?|abcdef(?:ghijkl)?|12345(?:67890|6789|678|67|6)?|letmein|welcome|iloveyou|antigone|arkade|bitcoin|satoshi/g;
const MIN_UNCOMMON_CHARACTERS = 6;

/**
 * Why `value` is too weak to protect a new account, or null. The passphrase is all that stands
 * between a copy of this browser's storage and the seed phrase, so guesses are free and offline.
 */
export function passphraseProblem(value: string): string | null {
  const text = value.trim().toLowerCase();
  if (text.length < MIN_PASSPHRASE_LENGTH) {
    return `Use at least ${MIN_PASSPHRASE_LENGTH} characters`;
  }
  if (/^[\d\s]+$/.test(text)) return "Use words or letters too, not only numbers";
  const compact = text.replace(/\s+/g, "");
  if (new Set(compact).size < MIN_DISTINCT_CHARACTERS || /^(.+?)\1+$/.test(compact)) {
    return "This repeats itself too much. Use different words";
  }
  if (compact.replace(COMMON, "").length < MIN_UNCOMMON_CHARACTERS) {
    return "This is easy to guess. Use four or more unrelated words";
  }
  return null;
}
