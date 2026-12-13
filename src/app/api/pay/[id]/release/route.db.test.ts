import { beforeAll, describe, expect, it } from "vitest";
import { CONTRACT_VERSIONS, CURRENT_VERSION } from "@/lib/contract/versions";
import { signedRequest, testKey } from "@/test/sign-request";

// POST /api/pay/:id/release: the buyer's one-round release, signed by the payment's buyer key. A
// legacy relay: only for contract versions whose `release` also needs the merchant.

type Db = typeof import("@/db").db;
let db: Db;
let POST: typeof import("@/app/api/pay/[id]/release/route").POST;

const merchant = testKey();
const buyer = testKey();
const RELEASE = { psbt: "cHNidP8=", checkpoints: ["cHNidP8="] };

let ipSeq = 0;
/** Each call from its own client IP (the route's rate limit is per IP) unless one is given. */
function call(
  id: string,
  body: unknown,
  { key = buyer, ip = `198.51.100.${++ipSeq}`, nonce = crypto.randomUUID() } = {}
) {
  const req = signedRequest({
    privateKey: key.privateKey,
    path: `/api/pay/${id}/release`,
    body,
    nonce,
  });
  req.headers.set("x-forwarded-for", ip);
  return POST(req, { params: Promise.resolve({ id }) });
}

async function payment(
  status: "awaiting_payment" | "paid",
  artifacts: { artifact: string; disputedArtifact: string } = {
    artifact: "{}",
    disputedArtifact: "{}",
  }
) {
  const id = "pay_" + crypto.randomUUID().replaceAll("-", "");
  await db.payment.create({
    data: {
      id,
      merchantPubkey: merchant.pubkey,
      nonce: "00".repeat(32),
      amount: 1000,
      fee: 330,
      feeBps: 100,
      description: "test",
      successUrl: "https://example.com/ok",
      cancelUrl: "https://example.com/cancel",
      artifact: artifacts.artifact,
      disputedArtifact: artifacts.disputedArtifact,
      expiresAt: new Date(Date.now() + 60_000),
      buyerPubkey: buyer.pubkey,
      status,
    },
  });
  return id;
}

beforeAll(async () => {
  process.env.NEXTAUTH_SECRET = "test-secret";
  ({ db } = await import("@/db"));
  ({ POST } = await import("@/app/api/pay/[id]/release/route"));
  const action = await db.signedAction.create({
    data: {
      pubkey: merchant.pubkey,
      method: "PUT",
      path: "/api/merchant/settings",
      ts: BigInt(Date.now()),
      nonce: crypto.randomUUID(),
      bodySha256: "00",
      signature: "00",
    },
  });
  await db.account.create({ data: { pubkey: merchant.pubkey, username: "m" } });
  await db.merchant.create({
    data: {
      pubkey: merchant.pubkey,
      displayName: "m",
      payoutAddress: "tark1x",
      settingsActionId: action.id,
    },
  });
});

describe("POST /api/pay/:id/release", () => {
  it("stores the release of a paid payment; the evidence keeps the hash, not the body", async () => {
    const id = await payment("paid");
    const nonce = crypto.randomUUID();
    const res = await call(id, RELEASE, { nonce });
    expect(res.status).toBe(200);
    const row = await db.payment.findUniqueOrThrow({ where: { id } });
    expect(JSON.parse(row.buyerReleasePsbt!)).toEqual(RELEASE);
    // The PSBTs are the evidence (in buyerReleasePsbt): the signed request is not stored twice.
    const action = await db.signedAction.findUniqueOrThrow({ where: { nonce } });
    expect(action).toMatchObject({ pubkey: buyer.pubkey, body: null });
    expect(action.bodySha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it("stores it for a payment on the first contract version (release needs the merchant)", async () => {
    const v1 = CONTRACT_VERSIONS.find((v) => v.label === "v1")!;
    const id = await payment("paid", v1);
    expect((await call(id, RELEASE)).status).toBe(200);
    expect((await db.payment.findUniqueOrThrow({ where: { id } })).buyerReleasePsbt).not.toBeNull();
  });

  it("answers 409 for a payment on the current version: the buyer releases alone, nothing to relay", async () => {
    const id = await payment("paid", CURRENT_VERSION);
    const res = await call(id, RELEASE);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: expect.stringMatching(/buyer alone/) });
    expect((await db.payment.findUniqueOrThrow({ where: { id } })).buyerReleasePsbt).toBeNull();
    // Nothing was announced to the merchant either.
    expect(await db.webhookEvent.count({ where: { paymentId: id } })).toBe(0);
  });

  it("answers 409 when the payment is not paid", async () => {
    const id = await payment("awaiting_payment");
    const res = await call(id, RELEASE);
    expect(res.status).toBe(409);
    expect((await db.payment.findUniqueOrThrow({ where: { id } })).buyerReleasePsbt).toBeNull();
  });

  it("answers 413 over the body cap, before anything is stored", async () => {
    const id = await payment("paid");
    const nonce = crypto.randomUUID();
    const big = { psbt: "A".repeat(49 * 1024), checkpoints: ["cHNidP8="] };
    expect((await call(id, big, { nonce })).status).toBe(413);
    expect(await db.signedAction.count({ where: { nonce } })).toBe(0);
  });

  it("answers 422 for a body that is not a release", async () => {
    const id = await payment("paid");
    for (const body of [
      { psbt: "cHNidP8=", checkpoints: [] },
      { psbt: "not base64!", checkpoints: ["cHNidP8="] },
      { psbt: "A".repeat(8_004), checkpoints: ["cHNidP8="] },
    ]) {
      expect((await call(id, body)).status).toBe(422);
    }
    expect((await db.payment.findUniqueOrThrow({ where: { id } })).buyerReleasePsbt).toBeNull();
  });

  it("rate-limits per IP before the payment lookup (429, not 404)", async () => {
    const unknown = "pay_" + "0".repeat(32);
    const ip = "203.0.113.77";
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) statuses.push((await call(unknown, RELEASE, { ip })).status);
    expect(statuses.slice(0, 10)).toEqual(Array(10).fill(404));
    expect(statuses[10]).toBe(429);
  });
});
