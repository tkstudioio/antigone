import type { ChatMessageDto, ChatReadDto } from "@/lib/backend/query-chat";
import { verifyChatMessages, type ChatParties } from "@/lib/chat-chain";
import { openChatMessage } from "@/lib/dispute-chat";
import { CHAT_MAX_MESSAGES, CHAT_PAGE_SIZE } from "@/validators/chat";

/**
 * The dispute chat as one reader verified it, grown page by page. Isomorphic and network-free (the
 * caller passes `readPage`), so the hook, the e2e script and the tests share it.
 */

/** One message as the thread shows it: only a verified message carries text. */
export type ChatLine = {
  id: number;
  sender: string;
  sentAt: string;
  /** Decrypted text of a verified message; null when it failed verification or decryption. */
  text: string | null;
  /** Why the message is not shown (bad signature, wrong sender, no key for this reader…). */
  problem: string | null;
  /** Who is behind `problem`: the server (the record is not authentic) or the message's author. */
  blame: "server" | "sender" | null;
};

export type ChatView = {
  writable: boolean;
  lines: ChatLine[];
  /** A message was dropped or reordered somewhere in the chain. */
  hasGap: boolean;
  /** The `prevHash` the next message must carry; undefined before the first read. */
  tailPrevHash: string | undefined;
};

export const EMPTY_CHAT: ChatView = {
  writable: false,
  lines: [],
  hasGap: false,
  tailPrevHash: undefined,
};

/** A chat that was read at least once: its tail is known. */
export type LoadedChatView = ChatView & { tailPrevHash: string };

/** The most pages a chat within its limits can fill (and one that says there is nothing more). */
const MAX_PAGES = Math.ceil(CHAT_MAX_MESSAGES / CHAT_PAGE_SIZE) + 1;

/**
 * Read what follows `view`, verify it as the continuation of the same chain and append it. A server
 * whose ids do not grow, or that never stops saying "more", is refused.
 */
export async function extendChat(params: {
  paymentId: string;
  privateKey: string;
  /** What this browser trusts: the verified contract's keys and the pinned arbiter. */
  parties: ChatParties;
  view: ChatView;
  readPage: (after: number) => Promise<ChatReadDto>;
}): Promise<LoadedChatView> {
  const { paymentId, privateKey, parties, view, readPage } = params;
  const fresh: ChatMessageDto[] = [];
  let after = view.lines.at(-1)?.id ?? 0;
  let writable = view.writable;
  for (let page = 0; ; page++) {
    if (page >= MAX_PAGES) throw new Error("The gateway returned more messages than a chat holds");
    const dto = await readPage(after);
    writable = dto.writable;
    for (const message of dto.messages) {
      if (message.id <= after) throw new Error("The gateway returned messages out of order");
      after = message.id;
      fresh.push(message);
    }
    if (!dto.hasMore || dto.messages.length === 0) break;
  }

  const verification = verifyChatMessages({
    paymentId,
    parties,
    messages: fresh,
    after: view.tailPrevHash,
  });
  const lines = await Promise.all(
    fresh.map(async (m): Promise<ChatLine> => {
      const base = { id: m.id, sender: m.senderPubkey, sentAt: m.sentAt };
      const result = verification.results.get(m.id);
      if (result?.status !== "verified") {
        return {
          ...base,
          text: null,
          problem: result?.reason ?? "Not verified",
          blame: result?.status === "refused" ? "sender" : "server",
        };
      }
      const opened = await openChatMessage(paymentId, privateKey, result.body);
      return { ...base, ...opened, blame: opened.problem === null ? null : "sender" };
    })
  );
  return {
    writable,
    lines: [...view.lines, ...lines],
    hasGap: view.hasGap || verification.hasGap,
    tailPrevHash: verification.tailPrevHash,
  };
}
