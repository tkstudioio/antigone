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
import { readLastSeen, writeLastSeen } from "@/lib/chat-last-seen";
import { EMPTY_CHAT, extendChat, type ChatView } from "@/lib/chat-view";
import { composeChatMessage } from "@/lib/dispute-chat";
import { derivePubkey } from "@/lib/utils";
import { CHAT_MESSAGE_MAX_CHARS } from "@/validators/chat";

export type { ChatLine, ChatView } from "@/lib/chat-view";

/** Between two reads of a chat the server takes messages for. */
const CHAT_POLL_MS = 30_000;
/**
 * And of one it says is closed: slower, but never off. "Closed" is only the server's word, and a
 * reader that stopped asking would miss whatever is written after it.
 */
const CHAT_CLOSED_POLL_MS = 5 * 60_000;

type ChatSource = { paymentId: string; privateKey: string; expected: ChatParties };

/**
 * The chat as this browser verified it. Each read asks only for the messages after the last one it
 * holds, verifies them against `expected` (what this browser trusts, never the server's word) and
 * appends them, so a poll of a quiet chat transfers nothing and re-verifies nothing. The hash of the
 * last message is remembered across sessions (`chat-last-seen.ts`) to notice a rollback; after one,
 * it is kept as it is, so the warning comes back until the missing messages do.
 */
const chatQuery = (queryClient: QueryClient, { paymentId, privateKey, expected }: ChatSource) => {
  const pubkey = privateKey ? derivePubkey(privateKey) : "";
  const queryKey = ["chat", paymentId, pubkey, expected] as const;
  return queryOptions({
    queryKey,
    queryFn: async () => {
      // Read before asking the server: another tab may store a newer message while we wait.
      const lastSeen = readLastSeen(paymentId);
      const view = await extendChat({
        paymentId,
        privateKey,
        parties: expected,
        view: queryClient.getQueryData<ChatView>(queryKey) ?? EMPTY_CHAT,
        lastSeen,
        readPage: (after) =>
          postSigned<ChatReadDto>(`/chat/${paymentId}/read`, { pubkey, after }, privateKey),
      });
      const last = view.hashes.at(-1);
      if (last && last !== lastSeen && !view.rolledBack) writeLastSeen(paymentId, last);
      return view;
    },
    retry: false,
  });
};

/** The verified, decrypted chat; polled while the page is visible (slowly once closed). */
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
    refetchInterval: (query) =>
      query.state.data?.writable === false ? CHAT_CLOSED_POLL_MS : CHAT_POLL_MS,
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
        if (!view.writable)
          throw new Error("The gateway is not accepting messages in this chat now");
        const body = await composeChatMessage({
          paymentId,
          privateKey,
          parties: expected,
          plaintext: text,
          prevHash: view.end.tailPrevHash,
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
