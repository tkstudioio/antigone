// End-to-end happy path on mutinynet (`pnpm e2e:happy`, docs/lifecycle.md "End-to-end check").
//
// Boots a throwaway embedded Postgres on :5436 and `next dev -p 3200` (never the dev database on
// :5433), then drives the app over HTTP like its users do: the admin signs the fee settings, the
// merchant registers, signs its payout address and webhook, creates an API key and payments; for
// each payment a buyer key registers and the contract is verified with the browser's own code
// (`verifyPaymentContract`) before a mutinynet wallet funds it. The tick (`GET /api/internal/tick`)
// does the watching, the keyless spends and the webhook deliveries; webhooks are checked with
// `verifyPaymentEvent` against the merchant's own key, payout script and pins (arbiter key, fee,
// timing).
//
//   P1 release   the buyer releases alone (release = buyer + operator): its browser builds the
//                spend from the verified contract and submits it (submitRelease), the merchant
//                does nothing: released, payment.released
//   P2 claim     after the (shortened) dispute window, the tick claims it: released
//   P3 bounce    a coin far below the amount: the tick bounces it to the buyer
//   P4 refund    the merchant refunds (its key): refunded
//   P5 dispute   the buyer disputes, the merchant refunds the disputed coin: disputed → refunded
//   P6 fallback  the buyer disputes, nobody arbitrates, the tick falls back after T2: resolved
//   P7 partial   the merchant offers a partial refund (signs first, POST .../refund-offer), the
//                buyer rebuilds it from its own verified view and co-signs: refunded with the
//                buyer's leg recorded, payment.refunded carries refundAmount
//
// The dispute window is shortened through DISPUTE_WINDOW_DAYS (and ARBITRATION_DAYS) in the app's
// environment so the claim and fallback legs run in minutes; P1 is released well before it ends.
// With `--write-fixtures` the spends are written to src/lib/contract/__fixtures__/ (R-P2-26) for
// `classifySpend`'s tests (re-run them with `pnpm test`).
//
// Needs the mutinynet test keys as JSON `{ funder, merchant, buyer, arbiter, owner }` (hex private
// keys; the funder holds the sats): E2E_KEYS (default spike/.keys.json, gitignored). Spends about
// 12,400 sats; the merchant's, fee and buyer outputs land at those keys' default Arkade addresses.
import { spawn, execSync, type ChildProcess } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import {
  createWriteStream,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DefaultVtxo,
  InMemoryBatchRegistrationRepository,
  InMemoryContractRepository,
  InMemoryVirtualTxRepository,
  InMemoryWalletRepository,
  SingleKey,
  Transaction,
  Wallet,
  networks,
  type VirtualCoin,
} from "@arkade-os/sdk";
import { schnorr } from "@noble/curves/secp256k1.js";
import { base64, hex } from "@scure/base";
import EmbeddedPostgres from "embedded-postgres";
import { addressToScript } from "@/lib/ark/address";
import { getOperatorInfo, OPERATOR_URL, type OperatorInfo } from "@/lib/ark/operator";
import { signMessage } from "@/lib/auth/signature";
import { PAYMENT_ACCESS_HEADER, linkOfHash } from "@/lib/link-pin";
import {
  NONCE_HEADER,
  SIGNATURE_HEADER,
  TIMESTAMP_HEADER,
  AUDIENCE_HEADER,
  bodySha256Hex,
  canonicalSignedMessage,
  loginChallengeMessage,
} from "@/lib/auth/signed-envelope";
import { newBuyerKey } from "@/lib/checkout-key";
import { deriveContract } from "@/lib/contract/derive";
import type { PaymentParams } from "@/lib/contract/params";
import {
  buildSpend,
  connectSpendClient,
  cosignPartialRefund,
  presignPartialRefund,
  readContractCoin,
  spendBuilder,
  submitRefund,
  submitRelease,
  type SpendCoin,
} from "@/lib/contract/spend";
import {
  verifyMerchantPayment,
  verifyPaymentContract,
  type GatewayTiming,
  type VerifiedPayment,
} from "@/lib/contract/verify";
import { derivePubkey } from "@/lib/utils";
import { verifyPaymentEvent } from "@/lib/webhooks/sign";

const PG_PORT = 5436;
const APP_PORT = 3200;
const HOOK_PORT = 3201;
const APP = `http://localhost:${APP_PORT}`;
// This script signs for, and verifies evidence as, the gateway it starts (`currentAudience`).
process.env.APP_URL = APP;
const AMOUNT = 2_000;
// P7: the buyer gets 700 back; the merchant keeps 970 after the 330-sat gateway fee (dust floor).
const PARTIAL_BUYER_AMOUNT = 700;
const DISPUTE_SEC = 240;
const ARBITRATION_SEC = 90;
const FEE_BPS = 100;
const WRITE_FIXTURES = process.argv.includes("--write-fixtures");
const FIXTURES = join(process.cwd(), "src/lib/contract/__fixtures__");

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const nowSec = () => Math.floor(Date.now() / 1000);
const log = (...args: unknown[]) =>
  console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...args);
function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`ASSERTION FAILED: ${message}`);
}

// --- Keys ------------------------------------------------------------------------------------------

type Key = { privateKey: string; pubkey: string };
// This process runs the browser's and the merchant's checks itself, on the shortened windows.
process.env.NEXT_PUBLIC_ALLOW_TEST_TIMING = "true";
const keysFile = process.env.E2E_KEYS ?? "spike/.keys.json";
if (!existsSync(keysFile)) {
  throw new Error(
    `No test keys at ${keysFile}: set E2E_KEYS to a JSON { funder, merchant, buyer, arbiter, owner }`
  );
}
const rawKeys = JSON.parse(readFileSync(keysFile, "utf8")) as Record<string, string>;
const key = (role: string): Key => {
  if (!/^[0-9a-f]{64}$/.test(rawKeys[role] ?? "")) throw new Error(`${keysFile}: no ${role} key`);
  return { privateKey: rawKeys[role], pubkey: derivePubkey(rawKeys[role]) };
};
const funderKey = key("funder");
const merchant = key("merchant");
const buyerWallet = key("buyer");
const arbiter = key("arbiter");
const owner = key("owner");

// Set by `init()` (the script is CommonJS: no top-level await).
let operator: OperatorInfo;
let payoutAddress = "";
let refundAddress = "";
let feeAddress = "";

async function init() {
  operator = await getOperatorInfo();
  const operatorXOnly = hex.decode(operator.signerPubkey).slice(1);
  // A key's default Arkade address on this operator (where a wallet of that key receives).
  const defaultAddress = (k: Key) =>
    new DefaultVtxo.Script({
      pubKey: schnorr.getPublicKey(hex.decode(k.privateKey)),
      serverPubKey: operatorXOnly,
      csvTimelock: { type: "seconds", value: BigInt(operator.exitDelay) },
    })
      .address(networks.mutinynet.hrp, operatorXOnly)
      .encode();
  payoutAddress = defaultAddress(merchant);
  refundAddress = defaultAddress(buyerWallet);
  feeAddress = defaultAddress(owner);
}

// --- Processes ---------------------------------------------------------------------------------------

const cleanups: (() => Promise<void> | void)[] = [];

let cleaning: Promise<void> | undefined;
/** Runs every cleanup once, newest first (the normal exit, an error and Ctrl+C share it). */
function cleanUp(): Promise<void> {
  cleaning ??= (async () => {
    for (const cleanup of [...cleanups].reverse()) {
      try {
        await cleanup();
      } catch (error) {
        console.error("cleanup:", error);
      }
    }
  })();
  return cleaning;
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    log(`${signal}: cleaning up`);
    void cleanUp().finally(() => process.exit(130));
  });
}

/** Stops `child` and its process tree, and waits (up to 15 s) until it has exited. */
async function kill(child: ChildProcess) {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  try {
    if (process.platform === "win32") {
      execSync(`taskkill /pid ${child.pid} /T /F`, { stdio: "ignore" });
    } else {
      process.kill(-child.pid, "SIGTERM");
    }
  } catch {
    // already gone
  }
  await Promise.race([exited, sleep(15_000)]);
}

/**
 * The only variables of this shell the app's processes inherit (a developer's shell may hold
 * secrets and a DATABASE_URL): what Windows, Node, pnpm/corepack and Prisma need to run, matched
 * case-insensitively. Everything else the app reads is set by `startApp`.
 */
const INHERITED_ENV =
  /^(PATH|PATHEXT|HOME|USERPROFILE|SYSTEMROOT|WINDIR|COMSPEC|TEMP|TMP|TMPDIR|APPDATA|LOCALAPPDATA|XDG_[A-Z_]+|PNPM_HOME|COREPACK_[A-Z_]+|NODE[A-Z_]*)$/i;
const inheritedEnv = (): NodeJS.ProcessEnv =>
  Object.fromEntries(
    Object.entries(process.env).filter(([name]) => INHERITED_ENV.test(name))
  ) as NodeJS.ProcessEnv;

async function startPostgres(): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), "antigone-pay-e2e-"));
  const pg = new EmbeddedPostgres({
    databaseDir: dir,
    port: PG_PORT,
    user: "postgres",
    password: "postgres",
    persistent: false,
    initdbFlags: ["--encoding=UTF8", "--locale=C"],
    onLog: () => {},
  });
  await pg.initialise();
  await pg.start();
  cleanups.push(async () => {
    await pg.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  await pg.createDatabase("antigone_pay_e2e");
  return `postgresql://postgres:postgres@localhost:${PG_PORT}/antigone_pay_e2e`;
}

const secrets = {
  cron: randomBytes(24).toString("hex"),
  nextAuth: randomBytes(32).toString("hex"),
  atRest: randomBytes(32).toString("base64"),
};

async function startApp(databaseUrl: string) {
  const env = {
    ...inheritedEnv(),
    DATABASE_URL: databaseUrl,
    NEXT_PUBLIC_ARK_OPERATOR_URL: OPERATOR_URL,
    APP_URL: APP,
    NEXTAUTH_URL: APP,
    NEXTAUTH_SECRET: secrets.nextAuth,
    CRON_SECRET: secrets.cron,
    AT_REST_KEY: secrets.atRest,
    ADMIN_PUBKEY: arbiter.pubkey,
    CHECKOUT_TTL_MINUTES: "30",
    PAY_WINDOW_MINUTES: "30",
    DISPUTE_WINDOW_DAYS: String(DISPUTE_SEC / 86_400),
    ARBITRATION_DAYS: String(ARBITRATION_SEC / 86_400),
    RENEW_WINDOW_HOURS: "24",
    // These windows are below the app's bounds: lifted in development builds only.
    NEXT_PUBLIC_ALLOW_TEST_TIMING: "true",
    // Its own build directory, outside `.next`: `next dev` allows one server per distDir, and a
    // developer's may run on `.next`.
    NEXT_DIST_DIR: ".next-e2e",
  };
  execSync("pnpm exec prisma migrate deploy", { stdio: "ignore", env });
  // `next dev` adds its distDir's type folders to tsconfig.json and rewrites next-env.d.ts: put
  // both back afterwards.
  for (const file of ["tsconfig.json", "next-env.d.ts"]) {
    if (!existsSync(file)) continue;
    const text = readFileSync(file, "utf8");
    cleanups.push(() => writeFileSync(file, text));
  }
  const logFile = join(tmpdir(), "antigone-pay-e2e-next.log");
  const out = createWriteStream(logFile);
  const child = spawn("pnpm", ["exec", "next", "dev", "-p", String(APP_PORT)], {
    env,
    shell: process.platform === "win32",
    detached: process.platform !== "win32",
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout?.pipe(out);
  child.stderr?.pipe(out);
  cleanups.push(() => kill(child));
  log(`next dev -p ${APP_PORT} starting (log: ${logFile})`);
  for (let i = 0; i < 90; i++) {
    if (child.exitCode !== null)
      throw new Error(`next dev exited (${child.exitCode}): see ${logFile}`);
    try {
      if ((await fetch(`${APP}/api/public/config`)).status < 500) return;
    } catch {
      // not up yet
    }
    await sleep(2_000);
  }
  throw new Error("next dev did not answer in 3 minutes");
}

/** The merchant's webhook endpoint: keeps every delivery (raw body + signature header). */
const hooks: { body: string; header: string }[] = [];
function startWebhookReceiver() {
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      hooks.push({ body, header: String(req.headers["x-gateway-signature"] ?? "") });
      res.writeHead(200).end("ok");
    });
  });
  server.listen(HOOK_PORT);
  cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
}

// --- HTTP like the browser and the merchant's server ---------------------------------------------

type Jar = Map<string, string>;
type HttpOptions = {
  json?: unknown;
  form?: Record<string, string>;
  jar?: Jar;
  bearer?: string;
  /** Sign the request (the v3 envelope, as `requestSigned`) with this private key. */
  sign?: string;
};

/**
 * The app's JSON, read loosely: the script checks what it needs with its own assertions (and the
 * browser's verification code), so field access is not typed.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

/** The access token of each payment's link, sent with every call to `/api/pay/<id>` as the page does. */
const linkTokens = new Map<string, string>();

async function http(
  method: string,
  path: string,
  opts: HttpOptions = {}
): Promise<{ status: number; data: unknown }> {
  const headers: Record<string, string> = {};
  let body: string | undefined;
  if (opts.json !== undefined) {
    body = JSON.stringify(opts.json);
    headers["content-type"] = "application/json";
  }
  if (opts.form) {
    body = new URLSearchParams(opts.form).toString();
    headers["content-type"] = "application/x-www-form-urlencoded";
  }
  if (opts.sign) {
    const ts = Date.now();
    const nonce = randomUUID();
    const bodySha256 = bodySha256Hex(new TextEncoder().encode(body ?? ""));
    headers[SIGNATURE_HEADER] = signMessage(
      canonicalSignedMessage({ audience: APP, method, path, ts, nonce, bodySha256 }),
      opts.sign
    );
    headers[TIMESTAMP_HEADER] = String(ts);
    headers[NONCE_HEADER] = nonce;
    headers[AUDIENCE_HEADER] = APP;
  }
  const token = linkTokens.get(/^\/api\/pay\/([^/]+)/.exec(path)?.[1] ?? "");
  if (token) headers[PAYMENT_ACCESS_HEADER] = token;
  if (opts.bearer) headers.authorization = `Bearer ${opts.bearer}`;
  if (opts.jar?.size) headers.cookie = [...opts.jar].map(([k, v]) => `${k}=${v}`).join("; ");
  const res = await fetch(APP + path, { method, headers, body, redirect: "manual" });
  for (const cookie of res.headers.getSetCookie()) {
    const pair = cookie.split(";")[0];
    const at = pair.indexOf("=");
    opts.jar?.set(pair.slice(0, at), pair.slice(at + 1));
  }
  const text = await res.text();
  let data: unknown = text;
  try {
    data = JSON.parse(text);
  } catch {
    // not JSON
  }
  return { status: res.status, data };
}

function ok(res: { status: number; data: unknown }, what: string): Json {
  if (res.status >= 300) throw new Error(`${what}: HTTP ${res.status} ${JSON.stringify(res.data)}`);
  return res.data;
}

/** Account registration + the challenge–response login, as the login page does it. */
async function signUpAndLogin(k: Key, username: string): Promise<Jar> {
  ok(
    await http("POST", "/api/auth/register", {
      json: { pubkey: k.pubkey, username },
      sign: k.privateKey,
    }),
    "register"
  );
  const jar: Jar = new Map();
  const challenge = ok(
    await http("POST", "/api/auth/challenge", { json: { pubkey: k.pubkey } }),
    "challenge"
  );
  const signature = signMessage(
    loginChallengeMessage(APP, challenge.nonce, k.pubkey),
    k.privateKey
  );
  const { csrfToken } = ok(await http("GET", "/api/auth/csrf", { jar }), "csrf");
  await http("POST", "/api/auth/callback/credentials", {
    jar,
    form: { csrfToken, pubkey: k.pubkey, nonce: challenge.nonce, signature, json: "true" },
  });
  assert(
    [...jar.keys()].some((name) => name.includes("session-token")),
    `${username}: no session cookie`
  );
  return jar;
}

// --- The test ----------------------------------------------------------------------------------------

type Payment = {
  label: string;
  id: string;
  buyer: Key;
  verified: VerifiedPayment;
};

let apiKey = "";
let merchantJar: Jar = new Map();
let webhookSecret = "";
let timing: GatewayTiming;

const tick = async () =>
  ok(await http("GET", "/api/internal/tick", { bearer: secrets.cron }), "tick") as {
    transitions: number;
    spends: Record<string, number>;
  };
const status = async (p: Payment) =>
  ok(await http("GET", `/api/v1/payments/${p.id}`, { bearer: apiKey }), "GET payment") as {
    status: string;
    txids: string[];
    paidAmount: number | null;
    refundedAmount: number | null;
  };
const view = async (p: Payment) => ok(await http("GET", `/api/pay/${p.id}`), "view");

async function untilStatus(p: Payment, wanted: string, timeoutMs = 240_000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const result = await tick();
    const current = await status(p);
    if (current.status === wanted) {
      log(`${p.label}: ${wanted}`, JSON.stringify(result.spends));
      return current;
    }
    await sleep(4_000);
  }
  throw new Error(
    `${p.label}: not ${wanted} after ${timeoutMs / 1000} s (is ${(await status(p)).status})`
  );
}

async function webhook(p: Payment, type: string, timeoutMs = 120_000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const hit = hooks.find((h) => h.body.includes(`"type":"${type}"`) && h.body.includes(p.id));
    if (hit) {
      const event = await verifyPaymentEvent(hit.body, hit.header, webhookSecret, 300, {
        merchantPk: merchant.pubkey,
        payoutScripts: [addressToScript(payoutAddress)],
        arbiterPk: arbiter.pubkey,
        maxFeeBps: FEE_BPS,
        timing,
        operator,
      });
      assert(event.type === type && event.data.paymentId === p.id, `${p.label}: webhook ${type}`);
      log(`${p.label}: webhook ${type} received and verified (${event.id})`);
      return event;
    }
    await tick();
    await sleep(3_000);
  }
  throw new Error(`${p.label}: no ${type} webhook`);
}

async function newPayment(label: string): Promise<Payment> {
  const created = ok(
    await http("POST", "/api/v1/payments", {
      bearer: apiKey,
      json: {
        amount: AMOUNT,
        reference: label,
        description: `e2e ${label}`,
        successUrl: "https://example.com/ok",
        cancelUrl: "https://example.com/cancel",
      },
    }),
    "create payment"
  );
  linkTokens.set(created.id, linkOfHash(new URL(created.checkoutUrl).hash)!.token);
  // The buyer's checkout: a fresh key, registered, and the contract verified with the browser's
  // code against the key, the refund address, the arbiter key and the operator's own info.
  const buyer = newBuyerKey();
  const registeredAt = nowSec();
  ok(
    await http("POST", `/api/pay/${created.id}/contract`, {
      json: { pubkey: buyer.pubkey, buyerRefundAddress: refundAddress },
      sign: buyer.privateKey,
    }),
    "register buyer"
  );
  const v = await view({ id: created.id } as Payment);
  const result = await verifyPaymentContract({
    params: v.contract.params,
    address: v.contract.address,
    contractVersion: v.contractVersion,
    paymentId: created.id,
    reference: v.reference,
    nonce: v.nonce,
    merchantSettingsAction: v.merchant.payoutAction,
    feeAddressAction: v.feeAddressAction,
    arbiterPin: arbiter.pubkey,
    operator,
    gateway: timing,
    expected: {
      amount: AMOUNT,
      merchantPk: merchant.pubkey,
      buyerPk: buyer.pubkey,
      buyerRefundAddress: refundAddress,
      registeredAt,
    },
  });
  assert(
    result.ok,
    `${label}: checkout verification ${JSON.stringify(!result.ok && result.mismatches)}`
  );
  log(`${label}: ${created.id} registered and verified, pay ${result.address}`);
  return { label, id: created.id, buyer, verified: result };
}

/**
 * The merchant's dashboard view of a payment and its verification in the merchant's own code
 * (`verifyMerchantPayment`, against the merchant key and every signed payout action).
 */
async function merchantView(p: Payment) {
  const detail = ok(
    await http("GET", `/api/merchant/payments/${p.id}`, { jar: merchantJar }),
    "merchant detail"
  );
  const mine = await verifyMerchantPayment({
    params: detail.contractParams,
    address: detail.contractAddress,
    contractVersion: detail.contractVersion,
    paymentId: p.id,
    reference: detail.reference,
    nonce: detail.nonce,
    payoutActions: detail.payoutActions,
    feeAddressAction: detail.feeAddressAction,
    arbiterPin: arbiter.pubkey,
    operator,
    gateway: timing,
    expected: {
      amount: detail.amount,
      merchantPk: merchant.pubkey,
      buyerPk: detail.buyerPubkey,
      buyerRefundAddress: detail.buyerRefundAddress,
      claimAt: Math.floor(Date.parse(detail.claimAt) / 1000),
    },
  });
  assert(
    mine.ok,
    `${p.label}: merchant verification ${JSON.stringify(!mine.ok && mine.mismatches)}`
  );
  return { detail, mine };
}

/** The coin the watcher follows, read from the operator's indexer at the verified contract. */
async function coinOf(p: Payment) {
  const client = await connectSpendClient();
  const v = await view(p);
  return { client, ...(await readContractCoin(client, p.verified.derived, v.coinOutpoint)) };
}

// Spends to turn into fixtures: [fixture name, payment, contract, function, txid, note].
const spends: [string, Payment, "open" | "disputed", string, string, string][] = [];

async function main() {
  await init();
  const databaseUrl = await startPostgres();
  startWebhookReceiver();
  await startApp(databaseUrl);
  timing = ok(await http("GET", "/api/public/config"), "config").timing;
  log("gateway timing", JSON.stringify(timing));

  // Admin: fee settings signed by the arbiter key (ADMIN_PUBKEY).
  const adminJar = await signUpAndLogin(arbiter, "e2e-arbiter");
  ok(
    await http("PUT", "/api/admin/settings", {
      jar: adminJar,
      json: { feeBps: FEE_BPS, feeAddress },
      sign: arbiter.privateKey,
    }),
    "admin settings"
  );

  // Merchant: account, signed payout address, signed webhook, API key.
  merchantJar = await signUpAndLogin(merchant, "e2e-merchant");
  ok(
    await http("PUT", "/api/merchant/settings", {
      jar: merchantJar,
      json: { displayName: "E2E Coffee", payoutAddress },
      sign: merchant.privateKey,
    }),
    "merchant settings"
  );
  ok(
    await http("PUT", "/api/merchant/webhook", {
      jar: merchantJar,
      json: { webhookUrl: `http://localhost:${HOOK_PORT}/hook` },
      sign: merchant.privateKey,
    }),
    "merchant webhook"
  );
  webhookSecret = ok(
    await http("POST", "/api/merchant/webhook-secret/reveal", {
      jar: merchantJar,
      json: {},
      sign: merchant.privateKey,
    }),
    "secret"
  ).secret;
  apiKey = ok(
    await http("POST", "/api/merchant/api-keys", {
      jar: merchantJar,
      json: { name: "e2e" },
      sign: merchant.privateKey,
    }),
    "api key"
  ).secret;
  log("merchant onboarded");

  const funder = await Wallet.create({
    identity: SingleKey.fromHex(funderKey.privateKey),
    service: { operatorUrl: OPERATOR_URL },
    storage: {
      walletRepository: new InMemoryWalletRepository(),
      contractRepository: new InMemoryContractRepository(),
      intentRepository: new InMemoryBatchRegistrationRepository(),
      virtualTxRepository: new InMemoryVirtualTxRepository(),
    },
  });
  log("funder available", (await funder.getBalance()).available);

  const payments: Payment[] = [];
  for (const label of [
    "P1-release",
    "P2-claim",
    "P3-bounce",
    "P4-refund",
    "P5-dispute-refund",
    "P6-fallback",
    "P7-partial-refund",
  ]) {
    payments.push(await newPayment(label));
  }
  const [release, claim, bounce, refund, disputeRefund, fallback, partial] = payments;
  for (const p of payments) {
    const value = p === bounce ? 400 : AMOUNT;
    log(
      `${p.label}: funding ${value} sats`,
      await funder.send({ address: p.verified.address, amount: value })
    );
  }

  // Paid, with a verified payment.paid webhook.
  for (const p of payments.filter((x) => x !== bounce)) await untilStatus(p, "paid");
  await webhook(release, "payment.paid");

  // P1: the buyer releases alone (pay page): `release` needs the buyer and the operator only,
  // so the buyer's browser builds it from its verified contract and submits it; the merchant does
  // nothing. The gateway no longer relays a presigned release for this contract version.
  {
    assert(release.verified.version.buyerOnlyRelease, "P1: the current contract is buyer-only");
    const buyerClient = await connectSpendClient({
      identity: SingleKey.fromHex(release.buyer.privateKey),
    });
    const { coin, at } = await coinOf(release);
    assert(at === "open", "P1 coin at the open contract");
    const outcome = await submitRelease(
      buyerClient,
      buildSpend("release", { params: release.verified.params, vtxo: coin }),
      release.verified.version
    );
    assert(outcome.kind === "submitted", "P1: the release was submitted");
    const arkTxid = outcome.txid;
    log("P1: release submitted", arkTxid);
    spends.push([
      "open.release",
      release,
      "open",
      "release",
      arkTxid,
      "buyer + operator signed (no merchant co-signature)",
    ]);
    await untilStatus(release, "released");
    await webhook(release, "payment.released");
  }

  // P7: a partial refund the merchant and the buyer agreed on. The merchant verifies the contract,
  // chooses the split and signs first (stored through its signed endpoint); the buyer's browser
  // rebuilds the same transaction from its own verified view, requires the merchant's PSBTs to be
  // exactly that build, signs its own and submits.
  {
    const { detail, mine } = await merchantView(partial);
    assert(detail.partialRefundSupported, "P7: the payment's contract has the partialRefund leaf");
    const { client, coin, at } = await coinOf(partial);
    assert(at === "open", "P7 coin at the open contract");
    const params = mine.params;
    const merchantShare = coin.value - params.fee - PARTIAL_BUYER_AMOUNT;
    const mineSpend = buildSpend("partialRefund", {
      params,
      vtxo: coin,
      at,
      split: { merchantShare },
    });
    const half = await presignPartialRefund(
      client,
      mineSpend,
      SingleKey.fromHex(merchant.privateKey)
    );
    ok(
      await http("POST", `/api/merchant/payments/${partial.id}/refund-offer`, {
        jar: merchantJar,
        json: { merchantShare, ...half },
        sign: merchant.privateKey,
      }),
      "store refund offer"
    );
    // The buyer's side: the public view says there is an offer; fetch it, rebuild, co-sign.
    const seen = await view(partial);
    assert(seen.refundOffer?.merchantShare === merchantShare, "P7: the receipt sees the offer");
    const offer = ok(await http("GET", `/api/pay/${partial.id}/refund-offer`), "get refund offer");
    const buyerClient = await connectSpendClient();
    const fresh = await readContractCoin(buyerClient, partial.verified.derived, seen.coinOutpoint);
    const buyerSpend = buildSpend("partialRefund", {
      params: partial.verified.params,
      vtxo: fresh.coin,
      at: fresh.at,
      split: { merchantShare: offer.merchantShare },
    });
    assert(
      buyerSpend.outputs.find((o) => o.script === params.buyerRefundScript)?.amount ===
        PARTIAL_BUYER_AMOUNT,
      "P7: the buyer's own build refunds the agreed amount"
    );
    const { arkTxid } = await cosignPartialRefund(
      buyerClient,
      buyerSpend,
      { psbt: offer.psbt, checkpoints: offer.checkpoints },
      SingleKey.fromHex(partial.buyer.privateKey),
      partial.verified.params.merchantPk
    );
    log("P7: partial refund finalized", arkTxid);
    spends.push([
      "open.partial-refund",
      partial,
      "open",
      "partialRefund",
      arkTxid,
      "merchant (chose the split) and buyer signed one round each; [merchant, buyer, fee]",
    ]);
    const done = await untilStatus(partial, "refunded");
    assert(
      done.refundedAmount === PARTIAL_BUYER_AMOUNT,
      `P7: refundedAmount ${done.refundedAmount} is the buyer's leg`
    );
    const event = await webhook(partial, "payment.refunded");
    assert(
      event.data.refundAmount === PARTIAL_BUYER_AMOUNT,
      "P7: payment.refunded carries refundAmount"
    );
    const after = ok(
      await http("GET", `/api/merchant/payments/${partial.id}`, { jar: merchantJar }),
      "merchant detail"
    );
    assert(after.refundOffer === null, "P7: the settled payment keeps no offer");
  }

  // P4: the merchant refunds with its key.
  const merchantClient = await connectSpendClient({
    identity: SingleKey.fromHex(merchant.privateKey),
  });
  {
    const { coin } = await coinOf(refund);
    const { txid } = await submitRefund(
      merchantClient,
      buildSpend("refund", { params: refund.verified.params, vtxo: coin })
    );
    spends.push([
      "open.refund",
      refund,
      "open",
      "refund",
      txid,
      "the merchant signs; the whole coin to the buyer",
    ]);
    await untilStatus(refund, "refunded");
  }

  // P5, P6: the buyer disputes (before T) with its key.
  for (const p of [disputeRefund, fallback]) {
    const buyerClient = await connectSpendClient({
      identity: SingleKey.fromHex(p.buyer.privateKey),
    });
    const { coin } = await coinOf(p);
    const spend = buildSpend("dispute", {
      params: p.verified.params,
      vtxo: coin,
      disputeScript: p.verified.derived.disputeScript,
    });
    const { txid } = await spendBuilder(buyerClient, spend).send();
    if (p === fallback)
      spends.push([
        "open.dispute-fallback",
        p,
        "open",
        "dispute",
        txid,
        "the buyer signs before T; the whole coin to PaymentDisputed (disputed.fallback spends it)",
      ]);
    await untilStatus(p, "disputed");
  }

  // P5: the merchant refunds the disputed coin.
  {
    const { coin, at } = await coinOf(disputeRefund);
    assert(at === "disputed", "P5 coin at the disputed contract");
    const { txid } = await submitRefund(
      merchantClient,
      buildSpend("refund", { params: disputeRefund.verified.params, vtxo: coin, at: "disputed" })
    );
    spends.push([
      "disputed.refund",
      disputeRefund,
      "disputed",
      "refund",
      txid,
      "the merchant signs a disputed coin back to the buyer",
    ]);
    await untilStatus(disputeRefund, "refunded");
  }

  // P3: the tick bounces the unfunded coin back to the buyer.
  {
    const client = await connectSpendClient();
    const end = Date.now() + 180_000;
    let spent: VirtualCoin | undefined;
    while (!spent && Date.now() < end) {
      await tick();
      const { vtxos } = await client.indexer!.getVtxos({
        scripts: [bounce.verified.derived.script],
      });
      spent = vtxos.find((v) => v.isSpent && v.arkTxId);
      if (!spent) await sleep(4_000);
    }
    assert(spent?.arkTxId, "P3: the tick bounced the coin");
    log("P3: bounced", spent.arkTxId);
    spends.push([
      "open.bounce",
      bounce,
      "open",
      "bounce",
      spent.arkTxId,
      "no key; a 400-sat coin for 2,000 (not funded)",
    ]);
  }

  // P2: after T the tick claims it.
  const claimAt = claim.verified.params.claimAt;
  if (nowSec() < claimAt + 5) {
    log(`P2: waiting ${claimAt + 5 - nowSec()} s for T`);
    await sleep((claimAt + 5 - nowSec()) * 1000);
  }
  const claimed = await untilStatus(claim, "released");
  spends.push([
    "open.claim",
    claim,
    "open",
    "claim",
    claimed.txids.at(-1)!,
    "no key, after T (the tick)",
  ]);
  await webhook(claim, "payment.released");

  // P6: after T2 nobody arbitrated: the tick falls back.
  const arbitrateBy = fallback.verified.params.arbitrateBy;
  if (nowSec() < arbitrateBy + 5) {
    log(`P6: waiting ${arbitrateBy + 5 - nowSec()} s for T2`);
    await sleep((arbitrateBy + 5 - nowSec()) * 1000);
  }
  const resolved = await untilStatus(fallback, "resolved");
  spends.push([
    "disputed.fallback",
    fallback,
    "disputed",
    "fallback",
    resolved.txids.at(-1)!,
    "no key, after T2 (the tick)",
  ]);

  log("all legs green:", spends.map(([name, , , , txid]) => `${name} ${txid}`).join(", "));
  if (WRITE_FIXTURES) await writeFixtures();
}

// --- Fixtures (R-P2-26) --------------------------------------------------------------------------

async function writeFixtures() {
  const client = await connectSpendClient();
  const indexer = client.indexer!;
  const decode = (raw: string) =>
    Transaction.fromPSBT(base64.decode(raw), { allowUnknown: true, allowUnknownOutputs: true });
  for (const [name, p, contract, fn, txid, note] of spends) {
    const [raw] = (await indexer.getVirtualTxs([txid])).txs;
    const tx = decode(raw);
    const input = tx.getInput(0);
    const leaf = hex.encode(input.tapLeafScript![0][1].slice(0, -1));
    // The Arkade transaction spends a checkpoint; the checkpoint spends the contract coin.
    const checkpoint = decode(
      (await indexer.getVirtualTxs([hex.encode(input.txid!)])).txs[0]
    ).getInput(0);
    const [coin] = (
      await indexer.getVtxos({
        outpoints: [{ txid: hex.encode(checkpoint.txid!), vout: checkpoint.index! }],
      })
    ).vtxos;
    const params: PaymentParams = p.verified.params;
    const derived = await deriveContract(params, operator);
    assert(
      derived.leaves[contract][fn] === leaf,
      `${name}: the final artifact reproduces the leaf`
    );
    assert(
      derived[contract === "open" ? "script" : "disputeScript"] === coin.script,
      `${name}: the coin's script`
    );
    const fixture = {
      name,
      contract,
      function: fn,
      note: `${note} (Task 2.12 e2e, ${p.label} ${p.id})`,
      txid,
      ranOn: "9085d53",
      leafMatches: ["9085d53"],
      leafFromFinalArtifact: true,
      scriptReproducedBy: "9085d53",
      params,
      unknownParams: [],
      paramSources: "the payment's frozen contract parameters (Task 2.12 e2e, final contract)",
      operator: {
        signerPubkey: operator.signerPubkey,
        emulatorPubkey: operator.emulatorPubkey,
        exitDelay: operator.exitDelay,
        network: operator.network,
      },
      coin: strip(coin),
      leaf,
      outputs: Array.from({ length: tx.outputsLength }, (_, i) => {
        const out = tx.getOutput(i);
        return { script: hex.encode(out.script!), amount: Number(out.amount) };
      }),
      psbt: raw,
    };
    writeFileSync(join(FIXTURES, `${name}.json`), JSON.stringify(fixture, null, 2) + "\n");
    log(`fixture ${name}.json written`);
  }
}

const strip = (v: SpendCoin & Partial<VirtualCoin>) => ({
  txid: v.txid,
  vout: v.vout,
  value: v.value,
  script: v.script,
  createdAt: v.createdAt,
  expiresAt: v.expiresAt,
  commitmentTxIds: v.commitmentTxIds,
  isPreconfirmed: v.isPreconfirmed,
  isSwept: v.isSwept,
  isUnrolled: v.isUnrolled,
  isSpent: v.isSpent,
  spentBy: v.spentBy,
  arkTxId: v.arkTxId,
  settledBy: v.settledBy,
});

void (async () => {
  let failed = false;
  try {
    await main();
    log("e2e:happy GREEN");
  } catch (error) {
    failed = true;
    console.error(error);
  } finally {
    await cleanUp();
  }
  process.exit(failed ? 1 : 0);
})();
