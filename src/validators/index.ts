import { z } from "zod";

export const MIN_PASSPHRASE_LENGTH = 8;

/** Passphrase field shared by the create/restore account forms. */
export const passphraseSchema = z
  .string()
  .min(
    MIN_PASSPHRASE_LENGTH,
    `The passphrase must be at least ${MIN_PASSPHRASE_LENGTH} characters`
  );

export const loginSchema = z.object({
  pubkey: z.string().min(1),
  nonce: z.string().min(1),
  signature: z.string().min(1),
});

export const challengeSchema = z.object({
  pubkey: z.string().min(1),
});

export const registerSchema = z.object({
  pubkey: z.string().min(1),
  username: z.string().min(2),
});
