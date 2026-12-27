import { wordlist } from "@scure/bip39/wordlists/english.js";

/** For new passphrases only: an existing one is never checked, or its account would be lost. */
export const MIN_PASSPHRASE_LENGTH = 12;
const MIN_DISTINCT_CHARACTERS = 6;

// A rough count of the guesses a passphrase takes, in bits: what each piece adds.
const COMMON_BITS = 6;
const WORD_BITS = 11; // one of the 2048 BIP39 words
const LETTER_BITS = 4.7;
const DIGIT_BITS = 3.3;
const SYMBOL_BITS = 5;
/** Four unrelated dictionary words. */
const MIN_BITS = 4 * WORD_BITS;

/** What guessing lists start from, besides plain words. */
const COMMON =
  "password passphrase passwort qwerty qwertz qwertyuiop asdfgh asdfghjkl zxcvbn zxcvbnm abcdef abcdefghijkl letmein welcome iloveyou sunshine princess football baseball superman batman starwars pokemon liverpool arsenal chelsea juventus barcelona michael jordan charlie shadow master killer trustno computer internet samsung google admin login secret antigone arkade bitcoin satoshi lightning wallet".split(
    " "
  );

const WORDS = new Map<string, number>([
  ...wordlist.map((word) => [word, WORD_BITS] as const),
  ...COMMON.map((word) => [word, COMMON_BITS] as const),
]);
const LONGEST_WORD = Math.max(...[...WORDS.keys()].map((word) => word.length));

const LEET: Record<string, string> = {
  "0": "o",
  "1": "i",
  "3": "e",
  "4": "a",
  "5": "s",
  "7": "t",
  "@": "a",
  $: "s",
  "!": "i",
};

function characterBits(character: string): number {
  if (/[a-z]/.test(character)) return LETTER_BITS;
  return /\d/.test(character) ? DIGIT_BITS : SYMBOL_BITS;
}

/** The cheapest way to spell `text` with known words and single characters; a word counts once. */
function estimateBits(text: string): number {
  const plain = text.replace(/[013457@$!]/g, (c) => LEET[c]);
  const best = [{ bits: 0, words: [] as string[] }];
  for (let end = 1; end <= text.length; end++) {
    const before = best[end - 1];
    best[end] = { bits: before.bits + characterBits(text[end - 1]), words: before.words };
    for (let start = Math.max(0, end - LONGEST_WORD); start < end; start++) {
      const word = plain.slice(start, end);
      const cost = WORDS.get(word);
      if (cost === undefined) continue;
      const { bits: base, words } = best[start];
      const bits = base + (words.includes(word) ? 0 : cost);
      if (bits < best[end].bits) best[end] = { bits, words: [...words, word] };
    }
  }
  return best[text.length].bits;
}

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
  // Long ones are strong enough by now, and the estimate would only cost time.
  if (compact.length <= 64 && estimateBits(compact) < MIN_BITS) {
    return "This is easy to guess. Use four or more unrelated words";
  }
  return null;
}
