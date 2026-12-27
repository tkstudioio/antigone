import { apiError } from "@/lib/api-route";
import { signedRoute } from "@/lib/auth/signed-route";
import { ChatError, sendChatMessage } from "@/lib/backend/mutations-chat";
import { chatMessageSchema } from "@/validators/chat";

// POST /api/chat/:id/messages — one end-to-end encrypted message of a payment's dispute chat, signed
// by the merchant, the buyer or the arbiter (signer `chat-party`: the body's `pubkey`). The signed
// action is the message's authorship proof and the link of the hash chain (`prevHash`).
export const POST = signedRoute({
  schema: chatMessageSchema,
  signer: "chat-party",
  // A 2,000-character message at 3 bytes per character, three wrapped keys and the hashes.
  maxBytes: 10 * 1024,
  rateLimit: { name: "chat-send", limit: 20, windowMs: 60_000 },
  handler: async ({ params, pubkey, payload, action }) => {
    try {
      const { id } = await sendChatMessage(params.id ?? "", pubkey, payload, action);
      return Response.json({ id }, { status: 201 });
    } catch (error) {
      if (error instanceof ChatError) return apiError(error.status, error.message);
      throw error;
    }
  },
});
