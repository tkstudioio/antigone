import { describe, expect, it } from "vitest";
import { currentAudience } from "@/lib/auth/audience";
import { signMessage } from "@/lib/auth/signature";
import { bodySha256Hex, canonicalSignedMessage } from "@/lib/auth/signed-envelope";
import type { SignedActionRecord } from "@/lib/auth/verify-signed-action";
import {
  CHAT_CLOCK_TOLERANCE_MS,
  chatGenesisHash,
  chatMessagesPath,
  nextPrevHash,
  verifyChatMessages,
  type ChainEnd,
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

const T0 = 1_700_000_000_000;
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
  sender: { privateKey: string; pubkey?: string },
  body: T,
  id: number,
  ts = T0 + id
) {
  const bodyText = JSON.stringify(body);
  const bodySha256 = bodySha256Hex(new TextEncoder().encode(bodyText));
  const env = {
    audience: currentAudience(),
    method: "POST",
    path: chatMessagesPath(PAYMENT),
    ts,
    nonce: `n${id}`,
  };
  const action: SignedActionRecord = {
    id,
    pubkey: sender.pubkey ?? body.pubkey,
    ...env,
    bodySha256,
    body: bodyText,
    signature: signMessage(canonicalSignedMessage({ ...env, bodySha256 }), sender.privateKey),
  };
  return { id, senderPubkey: action.pubkey, sentAt: new Date(id).toISOString(), action, body };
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
  const verify = (messages: readonly ChainMessageInput[], after?: ChainEnd) =>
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

  it("refuses the format before v2 and a malformed body, blaming no server, but checks their link", async () => {
    const [m1] = await thread();
    const { pubkey, prevHash, ciphertext, keys } = m1!.body;
    const old = { pubkey, prevHash, ciphertext, keys };
    const malformed = { ...m1!.body, commitment: "x" };
    for (const [body, reason] of [
      [old, "older format"],
      [malformed, "malformed"],
    ] as const) {
      const inPlace = verify([signBody(buyer, body, 1)]);
      expect(inPlace.results.get(1)).toMatchObject({
        status: "refused",
        reason: expect.stringContaining(reason),
      });
      // Its signed link is the right one: nothing is missing before it.
      expect(inPlace.hasGap).toBe(false);
      for (const link of ["ee".repeat(32), undefined, 7]) {
        const elsewhere = verify([signBody(buyer, { ...body, prevHash: link }, 1)]);
        expect(elsewhere.results.get(1)).toMatchObject({ status: "refused", gapBefore: true });
        expect(elsewhere.hasGap).toBe(true);
      }
    }
  });

  it("an unreadable record cannot join two histories (server and merchant)", async () => {
    const m1 = await signMessageAs(buyer, "one", chatGenesisHash(PAYMENT), 1);
    const m2 = await signMessageAs(merchant, "two", signedActionHash(m1.action), 2);
    const z = signBody(merchant, { v: 2, pubkey: merchant.pubkey, junk: 1 }, 4);
    const b5 = await signMessageAs(buyer, "reply", signedActionHash(z.action), 5);
    // What the buyer never saw, in the place of what it did.
    const f = await signMessageAs(merchant, "forged past", signedActionHash(m1.action), 3);
    expect(verify([m1, f, z, b5]).hasGap).toBe(true);
    expect(verify([m1, m2, z, b5]).hasGap).toBe(true);
    // A link in Z can suit one of the two histories, never both.
    const link = { v: 2, pubkey: merchant.pubkey, junk: 1, prevHash: signedActionHash(m2.action) };
    const linked = signBody(merchant, link, 4);
    expect(verify([m1, m2, linked]).hasGap).toBe(false);
    expect(verify([m1, f, linked]).hasGap).toBe(true);
  });

  it("a record that is not authentic always counts as a gap (server alone)", async () => {
    const [m1, m2, m3] = await thread();
    const m4 = await signMessageAs(buyer, "four", signedActionHash(m3!.action), 4);
    const stripped = { ...m3!, action: { ...m3!.action, body: null } };
    // M2 dropped, and M3's body removed so that its link cannot be read.
    const cut = verify([m1!, stripped, m4]);
    expect(cut.hasGap).toBe(true);
    expect(cut.results.get(3)).toMatchObject({ status: "tampered" });
    // Even with nothing dropped the link is not proven.
    for (const patch of [{ body: null }, { signature: "00".repeat(64) }, { body: "{}" }]) {
      const bad = { ...m3!, action: { ...m3!.action, ...patch } };
      expect(verify([m1!, m2!, bad, m4]).hasGap).toBe(true);
    }
    expect(verify([m1!, m2!, { ...m3!, action: null }]).hasGap).toBe(true);
    expect(verify([m1!, m2!, { ...m3!, senderPubkey: stranger.pubkey }, m4]).hasGap).toBe(true);
  });

  it("blames the sender for a message signed in another party's name", async () => {
    const body = await compose(merchant, "I am the buyer", chatGenesisHash(PAYMENT));
    const m = signBody(merchant, { ...body, pubkey: buyer.pubkey }, 1);
    expect(verify([m]).results.get(1)).toMatchObject({
      status: "refused",
      reason: expect.stringContaining("another party's name"),
    });
  });

  it("flags a message signed clearly before an earlier one, also across pages", async () => {
    const m1 = await signMessageAs(buyer, "one", chatGenesisHash(PAYMENT), 1);
    const at = async (ts: number) =>
      signBody(merchant, await compose(merchant, "two", signedActionHash(m1.action)), 2, ts);
    const tolerated = await at(m1.action.ts - CHAT_CLOCK_TOLERANCE_MS);
    expect(verify([m1, tolerated]).results.get(2)).toMatchObject({ backdated: false });
    const early = await at(m1.action.ts - CHAT_CLOCK_TOLERANCE_MS - 1);
    expect(verify([m1, early]).results.get(2)).toMatchObject({
      status: "verified",
      backdated: true,
      gapBefore: false,
    });
    expect(verify([early], verify([m1])).results.get(2)).toMatchObject({ backdated: true });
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
    expect(verify([m2!, m3!], first).hasGap).toBe(false);
    expect(verify([m3!], first).hasGap).toBe(true);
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
  const extend = (
    readPage: (after: number) => Promise<ChatReadDto>,
    view = EMPTY_CHAT,
    lastSeen?: string
  ) =>
    extendChat({
      paymentId: PAYMENT,
      privateKey: arbiter.privateKey,
      parties,
      view,
      lastSeen,
      readPage,
    });

  it("reads every page, verifies across them and then asks only for what is new", async () => {
    const all = await thread();
    const s = server(all);
    const view = await extend(s.readPage);
    expect(view.lines.map((l) => l.text)).toEqual(["hello", "hi", "ruling soon"]);
    expect(view.hasGap).toBe(false);
    expect(s.asked).toEqual([0, 2]);

    const m4 = await signMessageAs(buyer, "thanks", view.end.tailPrevHash, 4);
    const later = server([...all, m4]);
    const next = await extend(later.readPage, view);
    expect(later.asked).toEqual([3]);
    expect(next.lines.map((l) => l.text)).toEqual(["hello", "hi", "ruling soon", "thanks"]);
    expect(next.hasGap).toBe(false);
    expect((await extend(server([...all, m4]).readPage, next)).end).toEqual(next.end);
  });

  it("shows a gap the server left between two reads", async () => {
    const [m1, m2, m3] = await thread();
    const view = await extend(server([m1!]).readPage);
    expect((await extend(server([m1!, m3!]).readPage, view)).hasGap).toBe(true);
    expect((await extend(server([m1!, m2!, m3!]).readPage, view)).hasGap).toBe(false);
  });

  it("says who is to blame for a message it cannot show", async () => {
    const [m1] = await thread();
    // The buyer gives the merchant a wrap that does not open for it, and signs that: the arbiter,
    // whose own wrap is good, is warned too instead of reading what the merchant cannot.
    const body = {
      ...m1!.body,
      keys: m1!.body.keys.map((k) =>
        k.recipientPubkey === merchant.pubkey
          ? { ...k, wrappedCek: m1!.body.keys[1]!.wrappedCek }
          : k
      ),
    };
    const bySender = await extend(server([signBody(buyer, body, 1)]).readPage);
    expect(bySender.lines[0]).toMatchObject({
      text: null,
      blame: "sender",
      problem: ENVELOPE_PROBLEMS["wraps-mismatch"],
    });
    const forged = { ...m1!, action: { ...m1!.action, signature: "00".repeat(64) } };
    const byServer = await extend(server([forged]).readPage);
    expect(byServer.lines[0]).toMatchObject({ text: null, blame: "server", signedAt: null });
  });

  it("shows the time the author signed, whatever the server says", async () => {
    const [m1, m2] = await thread();
    const altered = { ...m2!, sentAt: "2001-01-01T00:00:00.000Z" };
    const view = await extend(server([m1!, altered]).readPage);
    expect(view.lines.map((l) => l.signedAt)).toEqual(
      [T0 + 1, T0 + 2].map((t) => new Date(t).toISOString())
    );
    // A signed number that is no date does not take the chat down.
    const huge = signBody(buyer, m1!.body, 1, Number.MAX_SAFE_INTEGER);
    const odd = await extend(server([huge]).readPage);
    expect(odd.lines[0]).toMatchObject({ text: "hello", signedAt: null });
  });

  it("notices that a message seen in an earlier session is gone", async () => {
    const all = await thread();
    const lastSeen = (await extend(server(all).readPage)).hashes.at(-1);
    expect(lastSeen).toBe(signedActionHash(all[2]!.action));

    const cut = await extend(server(all.slice(0, 2)).readPage, EMPTY_CHAT, lastSeen);
    // The chain that is left is intact: only the memory gives the server away.
    expect(cut).toMatchObject({ hasGap: false, rolledBack: true });
    expect((await extend(server([]).readPage, EMPTY_CHAT, lastSeen)).rolledBack).toBe(true);

    const m4 = await signMessageAs(buyer, "four", lastSeen!, 4);
    const grown = await extend(server([...all, m4]).readPage, EMPTY_CHAT, lastSeen);
    expect(grown.rolledBack).toBe(false);
    // Found in what the view already holds, too.
    expect((await extend(server([...all, m4]).readPage, grown, lastSeen)).rolledBack).toBe(false);
  });

  it("never remembers a record that is not authentic", async () => {
    const [m1, m2] = await thread();
    const forged = { ...m2!, action: { ...m2!.action, signature: "00".repeat(64) } };
    const view = await extend(server([m1!, forged]).readPage);
    expect(view.hashes).toEqual([signedActionHash(m1!.action)]);
  });

  it("refuses a server that replays ids or never stops", async () => {
    const [m1] = await thread();
    const same = async () => ({ writable: true, messages: [m1!], hasMore: true });
    await expect(extend(same)).rejects.toThrow(/out of order/);
    const withheld = async () => ({ writable: true, messages: [], hasMore: true });
    await expect(extend(withheld)).rejects.toThrow(/does not return them/);
    const endless = async (after: number) => ({
      writable: true,
      messages: [{ ...m1!, id: after + 1 }],
      hasMore: true,
    });
    await expect(extend(endless)).rejects.toThrow(/more messages than a chat holds/);
  });
});
