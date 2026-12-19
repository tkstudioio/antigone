"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { toast } from "@tkstudio/design-system";
import { z } from "zod";
import { postSigned } from "@/lib/auth/signed-request";
import type { ChatMessageDto, ChatReadDto } from "@/lib/backend/query-chat";
import {
  CHAT_CHAIN_CONFLICT_MESSAGE,
  verifyChatMessages,
  type ChatParties,
} from "@/lib/chat-chain";
import { assertChatParties, composeChatMessage, openChatMessage } from "@/lib/dispute-chat";
import { derivePubkey } from "@/lib/utils";
import { CHAT_MESSAGE_MAX_CHARS } from "@/validators/chat";

/** One message as the thread shows it: only a verified message carries text. */
export type ChatLine = {
  id: number;
  sender: string;
  sentAt: string;
  /** Decrypted text of a verified message; null when it failed verification or decryption. */
  text: string | null;
  /** Why the message is not shown (bad signature, wrong sender, no key for this reader…). */
  problem: string | null;
};

export type ChatView = {
  writable: boolean;
  lines: ChatLine[];
  /** A message was dropped or reordered somewhere in the chain. */
  hasGap: boolean;
  /** The `prevHash` the next message must carry. */
  tailPrevHash: string;
};

const chatKey = (paymentId: string, pubkey: string) => ["chat", paymentId, pubkey] as const;

/**
 * Read, verify and decrypt a payment's chat for the key in this browser. `expected` is what this
 * browser trusts (merchant and buyer from the verified contract, arbiter from its pin): a server
 * that reports other parties is refused before anything is decrypted.
 */
async function loadChat(
  paymentId: string,
  privateKey: string,
  expected: ChatParties
): Promise<ChatView> {
  const pubkey = derivePubkey(privateKey);
  const dto = await postSigned<ChatReadDto>(`/chat/${paymentId}/read`, { pubkey }, privateKey);
  if (!dto.parties.buyer || !dto.parties.arbiter) throw new Error("The chat is not available");
  assertChatParties(
    { merchant: dto.parties.merchant, buyer: dto.parties.buyer, arbiter: dto.parties.arbiter },
    expected
  );
  const verification = verifyChatMessages({ paymentId, parties: expected, messages: dto.messages });
  const lines = await Promise.all(
    dto.messages.map(async (m: ChatMessageDto): Promise<ChatLine> => {
      const base = { id: m.id, sender: m.senderPubkey, sentAt: m.sentAt };
      const result = verification.results.get(m.id);
      if (result?.status !== "verified") {
        return { ...base, text: null, problem: result?.reason ?? "Not verified" };
      }
      // Decrypted from the SIGNED body, never from the server's separate fields.
      try {
        const text = await openChatMessage(privateKey, result.body);
        return text === null
          ? { ...base, text, problem: "This message was not addressed to your key" }
          : { ...base, text, problem: null };
      } catch {
        return { ...base, text: null, problem: "This message could not be decrypted" };
      }
    })
  );
  return {
    writable: dto.writable,
    lines,
    hasGap: verification.hasGap,
    tailPrevHash: verification.tailPrevHash,
  };
}

/** The verified, decrypted chat; polled every 10 s while mounted. */
export function useDisputeChat(params: {
  paymentId: string;
  privateKey: string | null;
  /** Null until every party is known and trusted (the arbiter from the browser's pin). */
  expected: ChatParties | null;
}) {
  const { paymentId, privateKey, expected } = params;
  return useQuery({
    queryKey: [...chatKey(paymentId, privateKey ? derivePubkey(privateKey) : ""), expected],
    queryFn: () => loadChat(paymentId, privateKey!, expected!),
    enabled: Boolean(privateKey && expected),
    refetchInterval: 10_000,
    retry: false,
  });
}

/**
 * Send one message: the tail is read fresh, the plaintext sealed for all three parties (the
 * arbiter being the pinned one), the body signed and posted. A stale tail (409) is read again and
 * re-signed, up to three times.
 */
export function useSendChatMessage(paymentId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: { privateKey: string; expected: ChatParties; text: string }) => {
      for (let attempt = 0; ; attempt++) {
        const view = await loadChat(paymentId, input.privateKey, input.expected);
        if (!view.writable) throw new Error("The chat is closed");
        const body = await composeChatMessage({
          privateKey: input.privateKey,
          parties: input.expected,
          plaintext: input.text,
          prevHash: view.tailPrevHash,
        });
        try {
          await postSigned(`/chat/${paymentId}/messages`, body, input.privateKey);
          return;
        } catch (error) {
          const stale = error instanceof Error && error.message === CHAT_CHAIN_CONFLICT_MESSAGE;
          if (!stale || attempt >= 2) throw error;
        }
      }
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["chat", paymentId] }),
    onError: (err) =>
      toast.error(err instanceof Error ? err.message : "Could not send the message"),
  });
}

const chatFormSchema = z.object({
  text: z.string().trim().min(1, "Write a message").max(CHAT_MESSAGE_MAX_CHARS),
});
export type ChatFormValues = z.infer<typeof chatFormSchema>;

export function useChatForm() {
  return useForm<ChatFormValues>({
    defaultValues: { text: "" },
    resolver: zodResolver(chatFormSchema),
  });
}
