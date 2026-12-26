import { describe, expect, it } from "vitest";
import { signMessage } from "@/lib/auth/signature";
import { bodySha256Hex, canonicalSignedMessage } from "@/lib/auth/signed-envelope";
import type { SignedActionRecord } from "@/lib/auth/verify-signed-action";
import {
  chatGenesisHash,
  chatMessagesPath,
  nextPrevHash,
  verifyChatMessages,
  type ChainMessageInput,
  type ChatParties,
} from "@/lib/chat-chain";
import { signedActionHash } from "@/lib/auth/verify-signed-action";
import { EMPTY_CHAT, extendChat } from "@/lib/chat-view";
import { composeChatMessage, ENVELOPE_PROBLEMS, openChatMessage } from "@/lib/dispute-chat";
import { newBuyerKey } from "@/lib/checkout-key";
import type { ChatReadDto } from "@/lib/backend/query-chat";
import {
  CHAT_MESSAGE_MAX_CHARS,
  chatMessageSchema,
  type ChatMessageInput,
} from "@/validators/chat";

const PAYMENT = "pay_" + "a".repeat(32);
const merchant = newBuyerKey();
const buyer = newBuyerKey();
const arbiter = newBuyerKey();
const stranger = newBuyerKey();
const parties: ChatParties = {
  merchant: merchant.pubkey,
  buyer: buyer.pubkey,
  arbiter: arbiter.pubkey,
};

const compose = (sender: { privateKey: string }, plaintext: string, prevHash: string) =>
  composeChatMessage({
    paymentId: PAYMENT,
    privateKey: sender.privateKey,
    parties,
    plaintext,
    prevHash,
  });

/** What `signedRoute` would store for a message: the real client envelope, signed. */
async function signMessageAs(
  sender: { privateKey: string },
  text: string,
  prevHash: string,
  id: number
) {
  return signBody(sender, await compose(sender, text, prevHash), id);
}

/** The stored message for any body, well formed or not, that `sender` signs. */
function signBody<T extends { pubkey: string }>(
  sender: { privateKey: string },
  body: T,
  id: number
) {
  const bodyText = JSON.stringify(body);
  const bodySha256 = bodySha256Hex(new TextEncoder().encode(bodyText));
  const env = {
    method: "POST",
    path: chatMessagesPath(PAYMENT),
    ts: 1_700_000_000_000 + id,
    nonce: `n${id}`,
  };
  const action: SignedActionRecord = {
    id,
    pubkey: body.pubkey,
    ...env,
    bodySha256,
    body: bodyText,
    signature: signMessage(canonicalSignedMessage({ ...env, bodySha256 }), sender.privateKey),
  };
  return { id, senderPubkey: body.pubkey, sentAt: new Date(id).toISOString(), action, body };
}

async function thread() {
  const m1 = await signMessageAs(buyer, "hello", chatGenesisHash(PAYMENT), 1);
  const m2 = await signMessageAs(merchant, "hi", signedActionHash(m1.action), 2);
  const m3 = await signMessageAs(arbiter, "ruling soon", signedActionHash(m2.action), 3);
  return [m1, m2, m3];
}

describe("compose and open", () => {
  it("each of the three keys decrypts a message, a fourth cannot", async () => {
    const [m1] = await thread();
    for (const k of [merchant, buyer, arbiter]) {
      expect(await openChatMessage(PAYMENT, k.privateKey, m1!.body)).toEqual({
        text: "hello",
        problem: null,
      });
    }
    expect(await openChatMessage(PAYMENT, stranger.privateKey, m1!.body)).toEqual({
      text: null,
      problem: ENVELOPE_PROBLEMS["not-addressed"],
    });
  });

  it("a message copied into another chat does not open", async () => {
    const [m1] = await thread();
    const elsewhere = await openChatMessage("pay_" + "b".repeat(32), arbiter.privateKey, m1!.body);
    expect(elsewhere.problem).toBe(ENVELOPE_PROBLEMS["unwrap-failed"]);
  });

  it("refuses to compose for a key that is not a party", async () => {
    await expect(compose(stranger, "x", chatGenesisHash(PAYMENT))).rejects.toThrow(/not a party/);
  });

  it("the longest text, in the widest characters, fits the schema and the route's body cap", async () => {
    for (const text of ["€".repeat(CHAT_MESSAGE_MAX_CHARS), "a", "😀".repeat(1000)]) {
      const body = await compose(buyer, text, chatGenesisHash(PAYMENT));
      expect(chatMessageSchema.safeParse(body).success).toBe(true);
      expect(JSON.stringify(body).length).toBeLessThan(10 * 1024);
      expect((await openChatMessage(PAYMENT, arbiter.privateKey, body)).text).toBe(text);
    }
  });
});

describe("verifyChatMessages", () => {
  const verify = (messages: readonly ChainMessageInput[], after?: string) =>
    verifyChatMessages({ paymentId: PAYMENT, parties, messages, after });

  it("verifies an intact chain and reports the tail", async () => {
    const t = await thread();
    const v = verify(t);
    expect(v.hasGap).toBe(false);
    expect([...v.results.values()].every((r) => r.status === "verified")).toBe(true);
    expect(v.tailPrevHash).toBe(nextPrevHash(PAYMENT, t));
  });

  it("detects a dropped message", async () => {
    const [m1, , m3] = await thread();
    const v = verify([m1!, m3!]);
    expect(v.hasGap).toBe(true);
    expect(v.results.get(3)).toMatchObject({ status: "verified", gapBefore: true });
  });

  it("detects a reordered message", async () => {
    const [m1, m2, m3] = await thread();
    expect(verify([m2!, m1!, m3!]).hasGap).toBe(true);
  });

  it("flags a bad signature, an unsigned row and a foreign sender", async () => {
    const [m1, m2] = await thread();
    const forged = { ...m1!, action: { ...m1!.action, signature: m2!.action.signature } };
    expect(verify([forged]).results.get(1)).toMatchObject({ status: "tampered" });
    const unsigned = { ...m1!, action: null as unknown as SignedActionRecord };
    expect(verify([unsigned]).results.get(1)).toMatchObject({ status: "tampered" });
    expect(verify([{ ...m1!, senderPubkey: stranger.pubkey }]).results.get(1)).toMatchObject({
      status: "tampered",
    });
  });

  it("refuses a message its author did not seal for exactly the three parties", async () => {
    // Signed by the merchant, but the arbiter's place is taken by another key.
    const body = await composeChatMessage({
      paymentId: PAYMENT,
      privateKey: merchant.privateKey,
      parties: { ...parties, arbiter: stranger.pubkey },
      plaintext: "between us",
      prevHash: chatGenesisHash(PAYMENT),
    });
    const m = signBody(merchant, body, 1);
    expect(verify([m]).results.get(1)).toMatchObject({ status: "refused" });
    expect(verify([m]).hasGap).toBe(false);
  });

  it("refuses the format before v2 and a malformed body, blaming no server", async () => {
    const [m1] = await thread();
    const { pubkey, prevHash, ciphertext, keys } = m1!.body;
    const old = signBody(buyer, { pubkey, prevHash, ciphertext, keys }, 1);
    expect(verify([old]).results.get(1)).toMatchObject({
      status: "refused",
      reason: expect.stringContaining("older format"),
    });
    const malformed = signBody(buyer, { ...m1!.body, commitment: "x" }, 1);
    expect(verify([malformed]).results.get(1)).toMatchObject({
      status: "refused",
      reason: expect.stringContaining("malformed"),
    });
  });

  it("the chain covers the commitment and every wrapped key", async () => {
    const [m1, m2] = await thread();
    // The author itself signs another version of its message: the next link no longer matches.
    const rewrapped: ChatMessageInput = {
      ...m1!.body,
      keys: [
        ...m1!.body.keys.slice(0, 2),
        { ...m1!.body.keys[2]!, wrappedCek: m1!.body.keys[1]!.wrappedCek },
      ],
    };
    for (const body of [rewrapped, { ...m1!.body, commitment: "ab".repeat(32) }]) {
      expect(verify([signBody(buyer, body, 1), m2!]).results.get(2)).toMatchObject({
        gapBefore: true,
      });
    }
    // Changing it without a new signature is caught on the message itself.
    const body = JSON.stringify(rewrapped);
    const edited = { ...m1!, action: { ...m1!.action, body } };
    expect(verify([edited]).results.get(1)).toMatchObject({ status: "tampered" });
  });

  it("verifies a later page as the continuation of the earlier one", async () => {
    const [m1, m2, m3] = await thread();
    const first = verify([m1!]);
    expect(verify([m2!, m3!], first.tailPrevHash).hasGap).toBe(false);
    expect(verify([m3!], first.tailPrevHash).hasGap).toBe(true);
  });
});

describe("extendChat", () => {
  type Stored = Awaited<ReturnType<typeof thread>>;
  /** A server that pages through `stored`, `size` at a time; counts its calls. */
  const server = (stored: Stored, size = 2) => {
    const asked: number[] = [];
    const readPage = async (after: number): Promise<ChatReadDto> => {
      asked.push(after);
      const rest = stored.filter((m) => m.id > after);
      return { writable: true, messages: rest.slice(0, size), hasMore: rest.length > size };
    };
    return { asked, readPage };
  };
  const extend = (readPage: (after: number) => Promise<ChatReadDto>, view = EMPTY_CHAT) =>
    extendChat({ paymentId: PAYMENT, privateKey: arbiter.privateKey, parties, view, readPage });

  it("reads every page, verifies across them and then asks only for what is new", async () => {
    const all = await thread();
    const s = server(all);
    const view = await extend(s.readPage);
    expect(view.lines.map((l) => l.text)).toEqual(["hello", "hi", "ruling soon"]);
    expect(view.hasGap).toBe(false);
    expect(s.asked).toEqual([0, 2]);

    const m4 = await signMessageAs(buyer, "thanks", view.tailPrevHash, 4);
    const later = server([...all, m4]);
    const next = await extend(later.readPage, view);
    expect(later.asked).toEqual([3]);
    expect(next.lines.map((l) => l.text)).toEqual(["hello", "hi", "ruling soon", "thanks"]);
    expect(next.hasGap).toBe(false);
    expect((await extend(server([...all, m4]).readPage, next)).tailPrevHash).toBe(
      next.tailPrevHash
    );
  });

  it("shows a gap the server left between two reads", async () => {
    const [m1, m2, m3] = await thread();
    const view = await extend(server([m1!]).readPage);
    expect((await extend(server([m1!, m3!]).readPage, view)).hasGap).toBe(true);
    expect((await extend(server([m1!, m2!, m3!]).readPage, view)).hasGap).toBe(false);
  });

  it("says who is to blame for a message it cannot show", async () => {
    const [m1] = await thread();
    // The buyer gives the arbiter's slot a wrap that does not open for it, and signs that.
    const body = {
      ...m1!.body,
      keys: m1!.body.keys.map((k) => ({ ...k, wrappedCek: m1!.body.keys[0]!.wrappedCek })),
    };
    const bySender = await extend(server([signBody(buyer, body, 1)]).readPage);
    expect(bySender.lines[0]).toMatchObject({ text: null, blame: "sender" });
    const forged = { ...m1!, action: { ...m1!.action, signature: "00".repeat(64) } };
    const byServer = await extend(server([forged]).readPage);
    expect(byServer.lines[0]).toMatchObject({ text: null, blame: "server" });
  });

  it("refuses a server that replays ids or never stops", async () => {
    const [m1] = await thread();
    const same = async () => ({ writable: true, messages: [m1!], hasMore: true });
    await expect(extend(same)).rejects.toThrow(/out of order/);
    const endless = async (after: number) => ({
      writable: true,
      messages: [{ ...m1!, id: after + 1 }],
      hasMore: true,
    });
    await expect(extend(endless)).rejects.toThrow(/more messages than a chat holds/);
  });
});
