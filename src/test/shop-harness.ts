import { ArkAddress } from "@arkade-os/sdk";
import { schnorr } from "@noble/curves/secp256k1.js";
import { hex } from "@scure/base";
import { expect } from "vitest";
import { OPERATOR } from "@/lib/contract/fixtures";
import { FEE_SETTINGS_PATH } from "@/lib/fee-address";
import { signedRequest, testKey } from "@/test/sign-request";

// Real routes called as their real clients do, for db tests that need a whole shop. The test file mocks
// the operator (`OPERATOR_INFO`) and `getServerSession` (`session.current`).

export const OPERATOR_INFO = { ...OPERATOR, dust: 330 };
export type Key = ReturnType<typeof testKey>;

export const session: { current: { user: { pubkey: string; isAdmin: boolean } } | null } = {
  current: null,
};
export const arbiter = testKey();

export const arkAddress = () =>
  new ArkAddress(
    hex.decode(OPERATOR.signerPubkey).slice(1),
    schnorr.getPublicKey(schnorr.utils.randomSecretKey()),
    "tark"
  ).encode();

type Handler = (req: never, ctx: { params: Promise<never> }) => Promise<Response>;
type Route = { [method: string]: unknown };
let ip = 0;

/** A signed request over the real handler: the response whatever its status. */
export async function send(
  route: Route,
  key: Key,
  method: string,
  path: string,
  body: object,
  params: object = {},
  headers: Record<string, string> = {}
): Promise<Response> {
  const req = signedRequest({ privateKey: key.privateKey, path, body, method });
  req.headers.set("x-forwarded-for", `198.51.100.${++ip}`);
  for (const [name, value] of Object.entries(headers)) req.headers.set(name, value);
  return (route[method] as Handler)(req as never, { params: Promise.resolve(params as never) });
}

/** {@link send}, which must succeed: its JSON. */
export async function call(...args: Parameters<typeof send>) {
  const res = await send(...args);
  const answer = await res.json();
  expect(res.status, JSON.stringify(answer)).toBeLessThan(300);
  return answer;
}

/** The gateway's signed fee settings (needed once per database). */
export async function setUpGateway() {
  process.env.ADMIN_PUBKEY = arbiter.pubkey;
  process.env.NEXTAUTH_SECRET = "test-secret";
  session.current = { user: { pubkey: arbiter.pubkey, isAdmin: true } };
  await call(await import("@/app/api/admin/settings/route"), arbiter, "PUT", FEE_SETTINGS_PATH, {
    feeBps: 100,
    feeAddress: arkAddress(),
  });
}

/** A registered merchant with signed settings and a webhook. */
export async function newShop(displayName = "Acme", webhookUrl = "https://hooks.example/a") {
  const key = testKey();
  const { pubkey } = key;
  await call(await import("@/app/api/auth/register/route"), key, "POST", "/api/auth/register", {
    pubkey,
    username: displayName,
  });
  session.current = { user: { pubkey, isAdmin: false } };
  await call(
    await import("@/app/api/merchant/settings/route"),
    key,
    "PUT",
    "/api/merchant/settings",
    { displayName, payoutAddress: arkAddress() }
  );
  await call(
    await import("@/app/api/merchant/webhook/route"),
    key,
    "PUT",
    "/api/merchant/webhook",
    { webhookUrl }
  );
  return key;
}

export const ORDER = {
  amount: 100_000,
  description: "Two coffees",
  items: [{ name: "Coffee", unitPrice: 50_000, quantity: 2 }],
  reference: "order-42",
  successUrl: "https://shop.example/ok",
  cancelUrl: "https://shop.example/no",
};

export async function newOrder(merchantPubkey: string, order: Partial<typeof ORDER> = {}) {
  const { createPayment } = await import("@/lib/backend/mutations-payments");
  return (await createPayment(merchantPubkey, { ...ORDER, ...order })).payment;
}

/** The `c` parameter of a payment link: `<pin>.<token>`. */
export const accessOf = (checkoutUrl: string) =>
  new URL(checkoutUrl).hash.slice("#c=".length).split(".")[1] ?? "";

/** The buyer registers through the full link. */
export async function registerBuyer(payment: { id: string; checkoutUrl: string }) {
  const { id } = payment;
  const buyer = testKey();
  await call(
    await import("@/app/api/pay/[id]/contract/route"),
    buyer,
    "POST",
    `/api/pay/${id}/contract`,
    { pubkey: buyer.pubkey, buyerRefundAddress: arkAddress() },
    { id },
    { "x-payment-access": accessOf(payment.checkoutUrl) }
  );
  return buyer;
}
