import { describe, expect, it } from "vitest";
import { currentAudience } from "@/lib/auth/audience";
import { signMessage } from "@/lib/auth/signature";
import { bodySha256Hex, canonicalSignedMessage } from "@/lib/auth/signed-envelope";
import type { SignedActionRecord } from "@/lib/auth/verify-signed-action";
import {
  chatGenesisHash,
  chatMessagesPath,
  nextPrevHash,
  verifyChatMessages,
  type ChatParties,
} from "@/lib/chat-chain";
import { signedActionHash } from "@/lib/auth/verify-signed-action";
import { openEnvelope, buildEnvelope } from "@/lib/crypto/message-envelope";
import { assertChatParties, composeChatMessage, openChatMessage } from "@/lib/dispute-chat";
import { newBuyerKey } from "@/lib/checkout-key";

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

/** What `signedRoute` would store for a message: the real client envelope, signed. */
async function signMessageAs(
  sender: { privateKey: string },
  text: string,
  prevHash: string,
  id: number
) {
  const body = await composeChatMessage({
    privateKey: sender.privateKey,
    parties,
    plaintext: text,
    prevHash,
  });
  const bodyText = JSON.stringify(body);
  const bodySha256 = bodySha256Hex(new TextEncoder().encode(bodyText));
  const env = {
    audience: currentAudience(),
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
  return { id, senderPubkey: body.pubkey, action, body };
}

async function thread() {
  const m1 = await signMessageAs(buyer, "hello", chatGenesisHash(PAYMENT), 1);
  const m2 = await signMessageAs(merchant, "hi", signedActionHash(m1.action), 2);
  const m3 = await signMessageAs(arbiter, "ruling soon", signedActionHash(m2.action), 3);
  return [m1, m2, m3];
}

describe("envelope", () => {
  it("each of the three keys decrypts a message, a fourth cannot", async () => {
    const [m1] = await thread();
    for (const k of [merchant, buyer, arbiter]) {
      expect(await openChatMessage(k.privateKey, m1!.body)).toBe("hello");
    }
    expect(await openChatMessage(stranger.privateKey, m1!.body)).toBeNull();
    // Forcing a stranger's key through someone else's wrapped CEK fails authentication.
    await expect(
      openEnvelope({
        recipientPrivHex: stranger.privateKey,
        wrapperPubHex: buyer.pubkey,
        ciphertext: m1!.body.ciphertext,
        wrappedCek: m1!.body.keys[0]!.wrappedCek,
      })
    ).rejects.toThrow();
  });

  it("buildEnvelope never puts the plaintext in the ciphertext", async () => {
    const env = await buildEnvelope({
      senderPrivHex: buyer.privateKey,
      senderPubHex: buyer.pubkey,
      recipientPubkeys: [merchant.pubkey],
      plaintext: "secret words",
    });
    expect(env.ciphertext.startsWith("v1:")).toBe(true);
    expect(env.ciphertext).not.toContain("secret");
  });

  it("refuses to compose for a key that is not a party", async () => {
    await expect(
      composeChatMessage({ privateKey: stranger.privateKey, parties, plaintext: "x", prevHash: "" })
    ).rejects.toThrow(/not a party/);
  });
});

describe("assertChatParties", () => {
  it("accepts the expected parties and refuses a swapped arbiter", () => {
    expect(() => assertChatParties(parties, parties)).not.toThrow();
    expect(() => assertChatParties({ ...parties, arbiter: stranger.pubkey }, parties)).toThrow(
      /arbiter/
    );
  });
});

describe("verifyChatMessages", () => {
  const verify = (messages: Awaited<ReturnType<typeof thread>>) =>
    verifyChatMessages({ paymentId: PAYMENT, parties, messages });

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
});
