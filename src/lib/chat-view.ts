import type { ChatMessageDto, ChatReadDto } from "@/lib/backend/query-chat";
import { verifyChatMessages, type ChainEnd, type ChatParties } from "@/lib/chat-chain";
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
  /**
   * When the author signed it (ISO), from the signed request; null when nothing proves a time. The
   * server's own `sentAt` is not shown: it could say anything.
   */
  signedAt: string | null;
  /** Signed clearly earlier than a message that comes before it: its time cannot be trusted. */
  backdated: boolean;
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
  /** Somewhere a link is broken or cannot be proven: messages may be missing or reordered. */
  hasGap: boolean;
  /** A message this browser saw in an earlier session is not in the chat any more. */
  rolledBack: boolean;
  /** Where the verified chain ends; undefined before the first read. */
  end: ChainEnd | undefined;
  /** Hashes of the authentic messages, in order: the last one is what to remember for next time. */
  hashes: string[];
};

export const EMPTY_CHAT: ChatView = {
  writable: false,
  lines: [],
  hasGap: false,
  rolledBack: false,
  end: undefined,
  hashes: [],
};

/** A chat that was read at least once: its end is known. */
export type LoadedChatView = ChatView & { end: ChainEnd };

/** The signed time as ISO; null for a number no `Date` can hold (a signer may write any integer). */
function isoTime(ts: number): string | null {
  const date = new Date(ts);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** The most pages a chat within its limits can fill (and one that says there is nothing more). */
const MAX_PAGES = Math.ceil(CHAT_MAX_MESSAGES / CHAT_PAGE_SIZE) + 1;

/**
 * Read what follows `view`, verify it as the continuation of the same chain and append it. A server
 * whose ids do not grow, that announces more messages without giving any, or that never stops saying
 * "more", is refused.
 */
export async function extendChat(params: {
  paymentId: string;
  privateKey: string;
  /** What this browser trusts: the verified contract's keys and the pinned arbiter. */
  parties: ChatParties;
  view: ChatView;
  /**
   * Hash of the last message seen in an earlier session or another tab, read BEFORE this call: a
   * chat that no longer contains it was rolled back.
   */
  lastSeen?: string | null;
  readPage: (after: number) => Promise<ChatReadDto>;
}): Promise<LoadedChatView> {
  const { paymentId, privateKey, parties, view, lastSeen, readPage } = params;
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
    if (!dto.hasMore) break;
    if (dto.messages.length === 0) {
      throw new Error("The gateway says there are more messages but does not return them");
    }
  }

  const verification = verifyChatMessages({
    paymentId,
    parties,
    messages: fresh,
    after: view.end,
  });
  const lines = await Promise.all(
    fresh.map(async (m): Promise<ChatLine> => {
      const base = { id: m.id, sender: m.senderPubkey };
      const result = verification.results.get(m.id);
      if (!result || result.status === "tampered") {
        const problem = result?.reason ?? "Not verified";
        return { ...base, signedAt: null, backdated: false, text: null, problem, blame: "server" };
      }
      const time = { signedAt: isoTime(result.signedAt), backdated: result.backdated };
      if (result.status === "refused") {
        return { ...base, ...time, text: null, problem: result.reason, blame: "sender" };
      }
      const opened = await openChatMessage(paymentId, privateKey, result.body);
      return { ...base, ...time, ...opened, blame: opened.problem === null ? null : "sender" };
    })
  );
  const hashes = [...view.hashes, ...verification.hashes];
  return {
    writable,
    lines: [...view.lines, ...lines],
    hasGap: view.hasGap || verification.hasGap,
    rolledBack: view.rolledBack || (lastSeen != null && !hashes.includes(lastSeen)),
    end: {
      tailPrevHash: verification.tailPrevHash,
      latestSignedAt: verification.latestSignedAt,
    },
    hashes,
  };
}
