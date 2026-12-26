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
    pubkey: signer.pubkey,
    prevHash,
    ciphertext: "v1:AAAAAAAAAAAAAAAA:BBBBBBBBBBBB",
    keys: recipients.map((recipientPubkey) => ({ recipientPubkey, wrappedCek: "v1:cek:cek" })),
  };
}

function send(id: string, signedBy: Key, body: unknown) {
  const path = `/api/chat/${id}/messages`;
  const req = signedRequest({ privateKey: signedBy.privateKey, path, body });
  req.headers.set("x-forwarded-for", `198.51.100.${++ip}`);
  return SEND(req, { params: Promise.resolve({ id }) });
}

function read(id: string, signedBy: Key, pubkey = signedBy.pubkey) {
  const path = `/api/chat/${id}/read`;
  const req = signedRequest({ privateKey: signedBy.privateKey, path, body: { pubkey } });
  req.headers.set("x-forwarded-for", `203.0.113.${++ip}`);
  return READ(req, { params: Promise.resolve({ id }) });
}

const GENESIS = (id: string) => chatGenesisHash(id);

describe("POST /api/chat/[id]/messages", () => {
  it("stores ciphertext with a key for each of the three parties, created by the first message", async () => {
    const p = await paymentWithBuyer({ dispute: true });
    expect(await db.chat.count()).toBe(0);
    const res = await send(p.id, p.buyer, messageBody(p.buyer, p, GENESIS(p.id)));
    expect(res.status).toBe(201);
    const row = await db.message.findFirstOrThrow({ include: { keys: true } });
    expect(row.senderPubkey).toBe(p.buyer.pubkey);
    expect(row.ciphertext.startsWith("v1:")).toBe(true);
    expect(row.keys.map((k) => k.recipientPubkey).sort()).toEqual(
      [p.merchant.pubkey, p.buyer.pubkey, arbiter.pubkey].sort()
    );
    // The server, not the client, records who wrapped.
    expect(row.keys.every((k) => k.wrapperPubkey === p.buyer.pubkey)).toBe(true);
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

describe("POST /api/chat/[id]/read", () => {
  it("returns ordered ciphertext with the caller's own key only", async () => {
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
    expect(json.parties).toEqual({
      merchant: p.merchant.pubkey,
      buyer: p.buyer.pubkey,
      arbiter: arbiter.pubkey,
    });
    expect(json.writable).toBe(true);
    expect(json.messages.map((m: { senderPubkey: string }) => m.senderPubkey)).toEqual([
      p.buyer.pubkey,
      p.merchant.pubkey,
    ]);
    for (const m of json.messages) {
      expect(m.ciphertext.startsWith("v1:")).toBe(true);
      expect(m.wrappedCek).toBe("v1:cek:cek");
      expect(m.action.pubkey).toBe(m.senderPubkey);
      expect(JSON.parse(m.action.body).ciphertext).toBe(m.ciphertext);
    }
    // The read request itself keeps only its hash.
    expect(
      (await db.signedAction.findFirstOrThrow({ where: { path: `/api/chat/${p.id}/read` } })).body
    ).toBeNull();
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
