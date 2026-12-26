"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import {
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { toast } from "@tkstudio/design-system";
import { z } from "zod";
import { postSigned } from "@/lib/auth/signed-request";
import type { ChatReadDto } from "@/lib/backend/query-chat";
import { CHAT_CHAIN_CONFLICT_MESSAGE, type ChatParties } from "@/lib/chat-chain";
import { EMPTY_CHAT, extendChat, type ChatView } from "@/lib/chat-view";
import { composeChatMessage } from "@/lib/dispute-chat";
import { derivePubkey } from "@/lib/utils";
import { CHAT_MESSAGE_MAX_CHARS } from "@/validators/chat";

export type { ChatLine, ChatView } from "@/lib/chat-view";

/** Between two reads of an open chat. A closed one is read once: nothing can be added to it. */
const CHAT_POLL_MS = 30_000;

type ChatSource = { paymentId: string; privateKey: string; expected: ChatParties };

/**
 * The chat as this browser verified it. Each read asks only for the messages after the last one it
 * holds, verifies them against `expected` (what this browser trusts, never the server's word) and
 * appends them, so a poll of a quiet chat transfers nothing and re-verifies nothing.
 */
const chatQuery = (queryClient: QueryClient, { paymentId, privateKey, expected }: ChatSource) => {
  const pubkey = privateKey ? derivePubkey(privateKey) : "";
  const queryKey = ["chat", paymentId, pubkey, expected] as const;
  return queryOptions({
    queryKey,
    queryFn: () =>
      extendChat({
        paymentId,
        privateKey,
        parties: expected,
        view: queryClient.getQueryData<ChatView>(queryKey) ?? EMPTY_CHAT,
        readPage: (after) =>
          postSigned<ChatReadDto>(`/chat/${paymentId}/read`, { pubkey, after }, privateKey),
      }),
    retry: false,
  });
};

/** The verified, decrypted chat; polled every 30 s while it is open and the page is visible. */
export function useDisputeChat(params: {
  paymentId: string;
  privateKey: string | null;
  /** Null until every party is known and trusted (the arbiter from the browser's pin). */
  expected: ChatParties | null;
}) {
  const { paymentId, privateKey, expected } = params;
  return useQuery({
    // Disabled until both are there, so the query function never runs with a placeholder.
    ...chatQuery(useQueryClient(), {
      paymentId,
      privateKey: privateKey ?? "",
      expected: expected ?? { merchant: "", buyer: "", arbiter: "" },
    }),
    enabled: Boolean(privateKey && expected),
    refetchInterval: (query) => (query.state.data?.writable === false ? false : CHAT_POLL_MS),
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
      const { privateKey, expected, text } = input;
      const query = chatQuery(queryClient, { paymentId, privateKey, expected });
      for (let attempt = 0; ; attempt++) {
        const view = await queryClient.fetchQuery({ ...query, staleTime: 0 });
        if (!view.writable) throw new Error("The chat is closed");
        const body = await composeChatMessage({
          paymentId,
          privateKey,
          parties: expected,
          plaintext: text,
          prevHash: view.tailPrevHash,
        });
        try {
          await postSigned(`/chat/${paymentId}/messages`, body, privateKey);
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
