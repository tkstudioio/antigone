import { ArkAddress } from "@arkade-os/sdk";
import { schnorr } from "@noble/curves/secp256k1.js";
import { hex } from "@scure/base";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { currentAudience } from "@/lib/auth/audience";
import { signMessage } from "@/lib/auth/signature";
import { bodySha256Hex, canonicalSignedMessage } from "@/lib/auth/signed-envelope";
import { signedActionHash } from "@/lib/auth/verify-signed-action";
import { chatGenesisHash, nextPrevHash } from "@/lib/chat-chain";
import { OPERATOR } from "@/lib/contract/fixtures";
import { FEE_SETTINGS_PATH } from "@/lib/fee-address";
import { MERCHANT_SETTINGS_PATH } from "@/lib/merchant/settings";
import { signedRequest, testKey } from "@/test/sign-request";
import {
  CHAT_MAX_MESSAGES_PER_SENDER,
  CHAT_MAX_PER_WINDOW,
  CHAT_MAX_UNCONFIRMED_PER_SENDER,
  CHAT_PAGE_SIZE,
  CHAT_WINDOW_MS,
} from "@/validators/chat";

vi.mock("@/lib/ark/operator", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ark/operator")>()),
  getOperatorInfo: vi.fn(async () => ({ ...OPERATOR, dust: 330 })),
}));

type Db = typeof import("@/db").db;
let db: Db;
let payments: typeof import("@/lib/backend/mutations-payments");
let settings: typeof import("@/lib/backend/mutations-settings");
let SEND: typeof import("@/app/api/chat/[id]/messages/route").POST;
let READ: typeof import("@/app/api/chat/[id]/read/route").POST;

const arbiter = testKey();
const signerXOnly = hex.decode(OPERATOR.signerPubkey).slice(1);
const arkAddress = () =>
  new ArkAddress(
    signerXOnly,
    schnorr.getPublicKey(schnorr.utils.randomSecretKey()),
    "tark"
  ).encode();

beforeAll(async () => {
  process.env.ADMIN_PUBKEY = arbiter.pubkey;
  process.env.NEXTAUTH_SECRET = "test-secret";
  ({ db } = await import("@/db"));
  payments = await import("@/lib/backend/mutations-payments");
  settings = await import("@/lib/backend/mutations-settings");
  ({ POST: SEND } = await import("@/app/api/chat/[id]/messages/route"));
  ({ POST: READ } = await import("@/app/api/chat/[id]/read/route"));
});

beforeEach(async () => {
  await db.payment.deleteMany();
  await db.setting.deleteMany();
});

async function signedPut(key: ReturnType<typeof testKey>, path: string, body: object) {
  const text = JSON.stringify(body);
  const bodySha256 = bodySha256Hex(new TextEncoder().encode(text));
  const envelope = {
    audience: currentAudience(),
    method: "PUT",
    path,
    ts: Date.now(),
    nonce: crypto.randomUUID(),
  };
  const row = await db.signedAction.create({
    data: {
      pubkey: key.pubkey,
      ...envelope,
      ts: BigInt(envelope.ts),
      bodySha256,
      body: text,
      signature: signMessage(canonicalSignedMessage({ ...envelope, bodySha256 }), key.privateKey),
    },
  });
  return row.id;
}

/** A paid payment with a registered buyer; `dispute` also records the buyer's dispute reason. */
async function paymentWithBuyer(opts: { dispute: boolean; status?: "paid" | "disputed" }) {
  const feeBody = { feeBps: 100, feeAddress: arkAddress() };
  await settings.saveAdminSettings(feeBody, await signedPut(arbiter, FEE_SETTINGS_PATH, feeBody));
  const merchant = testKey();
  const body = { displayName: "Acme Coffee", payoutAddress: arkAddress() };
  await db.account.create({ data: { pubkey: merchant.pubkey, username: "merchant" } });
  await db.merchant.create({
    data: {
      pubkey: merchant.pubkey,
      displayName: body.displayName,
      payoutAddress: body.payoutAddress,
      settingsActionId: await signedPut(merchant, MERCHANT_SETTINGS_PATH, body),
    },
  });
  const { payment } = await payments.createPayment(merchant.pubkey, {
    amount: 100_000,
    description: "Two coffees",
    successUrl: "https://shop.example/ok",
    cancelUrl: "https://shop.example/cancel",
  });
  const buyer = testKey();
  const disputeActionId = opts.dispute
    ? await signedPut(buyer, `/api/pay/${payment.id}/dispute`, {
        reason: "late",
        txid: "ab".repeat(32),
      })
    : null;
  await db.payment.update({
    where: { id: payment.id },
    data: {
      status: opts.status ?? "paid",
      buyerPubkey: buyer.pubkey,
      claimAt: new Date(Date.now() + 3_600_000),
      disputeActionId,
    },
  });
  return { id: payment.id, merchant, buyer };
}

type Key = ReturnType<typeof testKey>;
let ip = 0;
const asParty = (k: Key) => k.pubkey;

/** A well-formed message body (the ciphertext is opaque to the server). */
function messageBody(
  signer: Key,
  p: { merchant: Key; buyer: Key },
  prevHash: string,
  recipients = [p.merchant, p.buyer, arbiter].map(asParty)
) {
  return {
    v: 2,
    pubkey: signer.pubkey,
    prevHash,
    ephemeralPubkey: signer.pubkey,
    commitment: "cd".repeat(32),
    ciphertext: "v2:AAAAAAAAAAAAAAAA:BBBBBBBBBBBB",
    keys: recipients.map((recipientPubkey) => ({
      recipientPubkey,
      wrappedCek: `v2:AAAAAAAAAAAAAAAA:${"C".repeat(64)}`,
    })),
  };
}

/** The `prevHash` the next message of the payment must carry. */
async function tailOf(id: string) {
  const last = await db.message.findFirst({
    where: { chat: { paymentId: id } },
    orderBy: { id: "desc" },
    include: { signedAction: true },
  });
  if (!last) return chatGenesisHash(id);
  return signedActionHash({ ...last.signedAction, ts: Number(last.signedAction.ts) });
}

/** Send at the current tail. */
const say = async (p: Awaited<ReturnType<typeof paymentWithBuyer>>, sender: Key) =>
  send(p.id, sender, messageBody(sender, p, await tailOf(p.id)));

/** Put `count` earlier messages of `sender` in the chat, sent at `sentAt` (no real chain). */
async function backfill(id: string, sender: Key, count: number, sentAt: Date) {
  const chat = await db.chat.upsert({
    where: { paymentId: id },
    create: { paymentId: id },
    update: {},
  });
  for (let i = 0; i < count; i++) {
    const nonce = crypto.randomUUID();
    const action = await db.signedAction.create({
      data: {
        pubkey: sender.pubkey,
        method: "POST",
        path: `/api/chat/${id}/messages`,
        ts: BigInt(sentAt.getTime()),
        nonce,
        bodySha256: "00".repeat(32),
        body: "{}",
        signature: "00".repeat(64),
      },
    });
    await db.message.create({
      data: {
        chatId: chat.id,
        senderPubkey: sender.pubkey,
        prevHash: nonce,
        signedActionId: action.id,
        sentAt,
      },
    });
  }
}
const LONG_AGO = new Date(Date.now() - 10 * CHAT_WINDOW_MS);

function send(id: string, signedBy: Key, body: unknown) {
  const path = `/api/chat/${id}/messages`;
  const req = signedRequest({ privateKey: signedBy.privateKey, path, body });
  req.headers.set("x-forwarded-for", `198.51.100.${++ip}`);
  return SEND(req, { params: Promise.resolve({ id }) });
}

function read(id: string, signedBy: Key, pubkey = signedBy.pubkey, after?: number) {
  const path = `/api/chat/${id}/read`;
  const req = signedRequest({ privateKey: signedBy.privateKey, path, body: { pubkey, after } });
  req.headers.set("x-forwarded-for", `203.0.113.${++ip}`);
  return READ(req, { params: Promise.resolve({ id }) });
}

const GENESIS = (id: string) => chatGenesisHash(id);

describe("POST /api/chat/[id]/messages", () => {
  it("stores the envelope only as the signed body, in a chat created by the first message", async () => {
    const p = await paymentWithBuyer({ dispute: true });
    expect(await db.chat.count()).toBe(0);
    const res = await send(p.id, p.buyer, messageBody(p.buyer, p, GENESIS(p.id)));
    expect(res.status).toBe(201);
    const row = await db.message.findFirstOrThrow({ include: { signedAction: true } });
    expect(row.senderPubkey).toBe(p.buyer.pubkey);
    expect(JSON.parse(row.signedAction.body!)).toEqual(messageBody(p.buyer, p, GENESIS(p.id)));
  });

  it("refuses the envelope format before v2 (422)", async () => {
    const p = await paymentWithBuyer({ dispute: true });
    const { pubkey, prevHash, keys } = messageBody(p.buyer, p, GENESIS(p.id));
    const old = { pubkey, prevHash, keys, ciphertext: "v1:AAAAAAAAAAAAAAAA:BBBBBBBBBBBB" };
    expect((await send(p.id, p.buyer, old)).status).toBe(422);
    expect(await db.message.count()).toBe(0);
  });

  it("refuses a key that is not a party (403) and stores nothing", async () => {
    const p = await paymentWithBuyer({ dispute: true });
    const stranger = testKey();
    const res = await send(p.id, stranger, messageBody(stranger, p, GENESIS(p.id)));
    expect(res.status).toBe(403);
    expect(await db.message.count()).toBe(0);
  });

  it("refuses a party's name signed by someone else (401)", async () => {
    const p = await paymentWithBuyer({ dispute: true });
    const stranger = testKey();
    const res = await send(p.id, stranger, messageBody(p.merchant, p, GENESIS(p.id)));
    expect(res.status).toBe(401);
  });

  it("accepts all three parties as senders and 404s an unknown payment", async () => {
    const p = await paymentWithBuyer({ dispute: false, status: "disputed" });
    let prev = GENESIS(p.id);
    for (const sender of [p.buyer, p.merchant, arbiter]) {
      expect((await send(p.id, sender, messageBody(sender, p, prev))).status).toBe(201);
      const rows = await db.message.findMany({
        orderBy: { id: "asc" },
        include: { signedAction: true },
      });
      const last = rows[rows.length - 1]!;
      prev = signedActionHash({ ...last.signedAction, ts: Number(last.signedAction.ts) });
    }
    const ghost = "pay_" + "0".repeat(32);
    expect((await send(ghost, p.buyer, messageBody(p.buyer, p, GENESIS(ghost)))).status).toBe(404);
  });

  it("answers 409 for a stale prevHash and accepts the current tail", async () => {
    const p = await paymentWithBuyer({ dispute: true });
    expect((await send(p.id, p.buyer, messageBody(p.buyer, p, GENESIS(p.id)))).status).toBe(201);
    // Same tail again: the genesis is no longer the tail.
    expect((await send(p.id, p.merchant, messageBody(p.merchant, p, GENESIS(p.id)))).status).toBe(
      409
    );
    const first = await db.message.findFirstOrThrow({ include: { signedAction: true } });
    const tail = nextPrevHash(p.id, [
      { action: { ...first.signedAction, ts: Number(first.signedAction.ts) } },
    ]);
    expect((await send(p.id, p.merchant, messageBody(p.merchant, p, tail))).status).toBe(201);
    expect(await db.message.count()).toBe(2);
  });

  it("refuses an envelope that is not wrapped for exactly the three parties (422)", async () => {
    const p = await paymentWithBuyer({ dispute: true });
    const missingArbiter = messageBody(p.buyer, p, GENESIS(p.id), [
      p.merchant.pubkey,
      p.buyer.pubkey,
      testKey().pubkey,
    ]);
    expect((await send(p.id, p.buyer, missingArbiter)).status).toBe(422);
    const twice = messageBody(p.buyer, p, GENESIS(p.id), [
      p.merchant.pubkey,
      p.buyer.pubkey,
      p.buyer.pubkey,
    ]);
    expect((await send(p.id, p.buyer, twice)).status).toBe(422);
  });

  it("is closed (409) with no dispute, and after release, refund or resolution", async () => {
    const none = await paymentWithBuyer({ dispute: false });
    expect(
      (await send(none.id, none.buyer, messageBody(none.buyer, none, GENESIS(none.id)))).status
    ).toBe(409);

    for (const status of ["released", "refunded", "resolved"] as const) {
      const p = await paymentWithBuyer({ dispute: true });
      await db.payment.update({ where: { id: p.id }, data: { status } });
      const res = await send(p.id, p.buyer, messageBody(p.buyer, p, GENESIS(p.id)));
      expect(res.status, status).toBe(409);
    }
  });
});

describe("chat limits", () => {
  it("one sender's full budget does not take the others' room", async () => {
    const p = await paymentWithBuyer({ dispute: true, status: "disputed" });
    await backfill(p.id, p.buyer, CHAT_MAX_MESSAGES_PER_SENDER - 1, LONG_AGO);
    expect((await say(p, p.buyer)).status).toBe(201);
    const full = await say(p, p.buyer);
    expect(full.status).toBe(409);
    expect((await full.json()).error).toMatch(/full/);
    expect((await say(p, p.merchant)).status).toBe(201);
    expect((await say(p, arbiter)).status).toBe(201);
  });

  it("allows only a few messages until the watcher confirms the dispute", async () => {
    const p = await paymentWithBuyer({ dispute: true, status: "paid" });
    await backfill(p.id, p.buyer, CHAT_MAX_UNCONFIRMED_PER_SENDER - 1, LONG_AGO);
    expect((await say(p, p.buyer)).status).toBe(201);
    expect((await say(p, p.buyer)).status).toBe(409);
    expect((await say(p, p.merchant)).status).toBe(201);
    // The watcher saw the dispute transaction: the full budget applies.
    await db.payment.update({ where: { id: p.id }, data: { status: "disputed" } });
    expect((await say(p, p.buyer)).status).toBe(201);
  });

  it("limits a burst per sender (429), counted on the database", async () => {
    const p = await paymentWithBuyer({ dispute: true, status: "disputed" });
    await backfill(p.id, p.merchant, CHAT_MAX_PER_WINDOW, new Date());
    expect((await say(p, p.merchant)).status).toBe(429);
    expect((await say(p, p.buyer)).status).toBe(201);
    await db.message.updateMany({ data: { sentAt: LONG_AGO } });
    expect((await say(p, p.merchant)).status).toBe(201);
  });

  it("two messages racing for the last place cannot both be stored", async () => {
    const p = await paymentWithBuyer({ dispute: true, status: "disputed" });
    await backfill(p.id, p.buyer, CHAT_MAX_MESSAGES_PER_SENDER - 1, LONG_AGO);
    const tail = await tailOf(p.id);
    const both = [1, 2].map(() => send(p.id, p.buyer, messageBody(p.buyer, p, tail)));
    const statuses = (await Promise.all(both)).map((r) => r.status).sort();
    expect(statuses).toEqual([201, 409]);
  });

  it("keeps the nonce but not the body of a refused message", async () => {
    const p = await paymentWithBuyer({ dispute: false });
    expect((await say(p, p.buyer)).status).toBe(409);
    const row = await db.signedAction.findFirstOrThrow({
      where: { path: `/api/chat/${p.id}/messages` },
    });
    expect(row.body).toBeNull();
    expect(row.nonce).not.toBe("");
  });

  it("refuses a body over the cap (413)", async () => {
    const p = await paymentWithBuyer({ dispute: true });
    const body = messageBody(p.buyer, p, GENESIS(p.id));
    expect((await send(p.id, p.buyer, { ...body, pad: "x".repeat(10 * 1024) })).status).toBe(413);
  });
});

describe("POST /api/chat/[id]/read", () => {
  it("pages through the chat with `after`", async () => {
    const p = await paymentWithBuyer({ dispute: true, status: "disputed" });
    await backfill(p.id, p.buyer, CHAT_PAGE_SIZE + 1, LONG_AGO);
    const first = await (await read(p.id, p.merchant)).json();
    expect(first.messages).toHaveLength(CHAT_PAGE_SIZE);
    expect(first.hasMore).toBe(true);
    const last = first.messages.at(-1).id;
    const second = await (await read(p.id, p.merchant, p.merchant.pubkey, last)).json();
    expect(second.messages).toHaveLength(1);
    expect(second.messages[0].id).toBeGreaterThan(last);
    expect(second.hasMore).toBe(false);
    const none = await (
      await read(p.id, p.merchant, p.merchant.pubkey, second.messages[0].id)
    ).json();
    expect(none).toMatchObject({ messages: [], hasMore: false, writable: true });
    expect((await read(p.id, p.merchant, p.merchant.pubkey, -1)).status).toBe(422);
  });

  it("returns the signed messages in order and names no party keys", async () => {
    const p = await paymentWithBuyer({ dispute: true });
    let prev = GENESIS(p.id);
    for (const sender of [p.buyer, p.merchant]) {
      expect((await send(p.id, sender, messageBody(sender, p, prev))).status).toBe(201);
      const rows = await db.message.findMany({
        orderBy: { id: "desc" },
        take: 1,
        include: { signedAction: true },
      });
      prev = signedActionHash({ ...rows[0]!.signedAction, ts: Number(rows[0]!.signedAction.ts) });
    }
    const res = await read(p.id, p.merchant);
    expect(res.status).toBe(200);
    const json = await res.json();
    // A browser takes the keys from the contract and its pin, never from here.
    expect(Object.keys(json).sort()).toEqual(["hasMore", "messages", "writable"]);
    expect(json.writable).toBe(true);
    expect(json.messages.map((m: { senderPubkey: string }) => m.senderPubkey)).toEqual([
      p.buyer.pubkey,
      p.merchant.pubkey,
    ]);
    for (const m of json.messages) {
      expect(m.action.pubkey).toBe(m.senderPubkey);
      expect(JSON.parse(m.action.body).v).toBe(2);
    }
    // The read request leaves no evidence row, only its nonce for a few minutes.
    expect(await db.signedAction.count({ where: { path: `/api/chat/${p.id}/read` } })).toBe(0);
    expect(await db.signedNonce.count()).toBeGreaterThan(0);
  });

  it("refuses a non-party (403), a forged caller (401) and 404s an unknown payment", async () => {
    const p = await paymentWithBuyer({ dispute: true });
    const stranger = testKey();
    expect((await read(p.id, stranger)).status).toBe(403);
    expect((await read(p.id, stranger, p.buyer.pubkey)).status).toBe(401);
    expect((await read("pay_" + "0".repeat(32), p.buyer)).status).toBe(404);
  });

  it("stays readable by the parties after the payment is released, but not writable", async () => {
    const p = await paymentWithBuyer({ dispute: true });
    expect((await send(p.id, p.buyer, messageBody(p.buyer, p, GENESIS(p.id)))).status).toBe(201);
    await db.payment.update({ where: { id: p.id }, data: { status: "released" } });
    const json = await (await read(p.id, arbiter)).json();
    expect(json.writable).toBe(false);
    expect(json.messages).toHaveLength(1);
  });

  it("returns an empty chat for a payment nobody wrote to", async () => {
    const p = await paymentWithBuyer({ dispute: false });
    const json = await (await read(p.id, p.merchant)).json();
    expect(json).toMatchObject({ writable: false, messages: [] });
  });
});
