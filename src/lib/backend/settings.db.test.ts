import { ArkAddress } from "@arkade-os/sdk";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { addressToScript } from "@/lib/ark/address";
import { currentAudience } from "@/lib/auth/audience";
import { signMessage } from "@/lib/auth/signature";
import { bodySha256Hex, canonicalSignedMessage } from "@/lib/auth/signed-envelope";
import { FEE_SETTINGS_PATH } from "@/lib/fee-address";
import { testKey } from "@/test/sign-request";

type Db = typeof import("@/db").db;
let db: Db;
let mutations: typeof import("@/lib/backend/mutations-settings");
let queries: typeof import("@/lib/backend/query-settings");

const admin = testKey();
const address = new ArkAddress(
  new Uint8Array(32).fill(2),
  new Uint8Array(32).fill(3),
  "tark"
).encode();

beforeAll(async () => {
  process.env.ADMIN_PUBKEY = admin.pubkey;
  ({ db } = await import("@/db"));
  mutations = await import("@/lib/backend/mutations-settings");
  queries = await import("@/lib/backend/query-settings");
});

beforeEach(async () => {
  await db.setting.deleteMany();
});

/** Persist a real signed PUT, as `signedRoute` would, and return its row id. */
async function signedFeeAction(key: ReturnType<typeof testKey>, body: object) {
  const text = JSON.stringify(body);
  const bodySha256 = bodySha256Hex(new TextEncoder().encode(text));
  const envelope = {
    audience: currentAudience(),
    method: "PUT",
    path: FEE_SETTINGS_PATH,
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

describe("getFeeConfig", () => {
  it("throws GatewayNotConfiguredError when nothing is saved", async () => {
    await expect(queries.getFeeConfig()).rejects.toBeInstanceOf(queries.GatewayNotConfiguredError);
  });

  it("returns the fee, address and script from the arbiter-signed action", async () => {
    const body = { feeBps: 250, feeAddress: address };
    const id = await signedFeeAction(admin, body);
    await mutations.saveAdminSettings(body, id);

    expect(await queries.getFeeConfig()).toEqual({
      feeBps: 250,
      feeAddress: address,
      feeScript: addressToScript(address),
      feeAddressActionId: id,
    });
  });

  it("saving again replaces the single row", async () => {
    const first = await signedFeeAction(admin, { feeBps: 100, feeAddress: address });
    await mutations.saveAdminSettings({ feeBps: 100, feeAddress: address }, first);
    const second = await signedFeeAction(admin, { feeBps: 300, feeAddress: address });
    await mutations.saveAdminSettings({ feeBps: 300, feeAddress: address }, second);

    expect(await db.setting.count()).toBe(1);
    expect(await queries.getFeeConfig()).toMatchObject({
      feeBps: 300,
      feeAddressActionId: second,
    });
  });

  it("throws when the stored action was not signed by ADMIN_PUBKEY", async () => {
    const body = { feeBps: 100, feeAddress: address };
    const id = await signedFeeAction(testKey(), body);
    await mutations.saveAdminSettings(body, id);
    await expect(queries.getFeeConfig()).rejects.toBeInstanceOf(queries.GatewayNotConfiguredError);
  });

  it("throws when the settings row has no fee action", async () => {
    await db.setting.create({ data: { id: 1, feeBps: 100 } });
    await expect(queries.getFeeConfig()).rejects.toBeInstanceOf(queries.GatewayNotConfiguredError);
  });
});

describe("getPublicConfig", () => {
  it("exposes the arbiter key, the signed record and the network only", async () => {
    const body = { feeBps: 100, feeAddress: address };
    const id = await signedFeeAction(admin, body);
    await mutations.saveAdminSettings(body, id);

    const config = await queries.getPublicConfig("mutinynet");
    expect(config.arbiterPubkey).toBe(admin.pubkey);
    expect(config.network).toBe("mutinynet");
    expect(config.feeAddressAction).toMatchObject({ id, pubkey: admin.pubkey });
    const { gatewayTiming } = await import("@/lib/config");
    expect(config.timing).toEqual(gatewayTiming());
    expect(Object.keys(config).sort()).toEqual([
      "arbiterPubkey",
      "feeAddressAction",
      "network",
      "timing",
    ]);
  });

  it("returns a null action when not configured", async () => {
    expect((await queries.getPublicConfig("mutinynet")).feeAddressAction).toBeNull();
  });
});
