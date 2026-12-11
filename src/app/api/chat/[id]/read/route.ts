import { apiError } from "@/lib/api-route";
import { signedRoute } from "@/lib/auth/signed-route";
import { readChat } from "@/lib/backend/query-chat";
import { chatReadSchema } from "@/validators/chat";

// POST /api/chat/:id/read — the chat's ciphertext in order, for a merchant, buyer or arbiter. A
// signed POST because the buyer has no session and this repo has no signed GETs (the proxy
// requires signature headers on mutating requests only). Each call leaves a hash-only
// `SignedAction`; the signature is what proves the caller is a party.
export const POST = signedRoute({
  schema: chatReadSchema,
  signer: "chat-party",
  // Polled every 10 s by up to three parties, possibly behind one IP.
  rateLimit: { name: "chat-read", limit: 60, windowMs: 60_000 },
  storeBody: false,
  maxBytes: 1024,
  handler: async ({ params, pubkey }) => {
    const chat = await readChat(params.id ?? "", pubkey);
    return chat ? Response.json(chat) : apiError(404, "Payment not found");
  },
});
