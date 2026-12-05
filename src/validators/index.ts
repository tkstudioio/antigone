import { z } from "zod";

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
