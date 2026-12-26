// End-to-end dispute path on mutinynet (`pnpm e2e:dispute`, docs/contract/dispute.md).
//
// Same harness as e2e:happy-path.ts (copied, not shared: a refactor of the working script is not
// worth the risk): a throwaway embedded Postgres on :5438 and `next dev -p 3202` (webhook receiver
// on :3203), driven over HTTP like the users do, with the browser's own libraries.
//
//   D1 arbitrate  the buyer disputes (reason signed with its key), the three parties exchange one
//                 end-to-end encrypted chat message each, the arbiter verifies the dispute, splits
//                 70/30 and submits `arbitrate`: resolved, outputs [merchant, buyer, fee] on the
//                 indexer, payment.disputed and payment.resolved webhooks verified.
//                 Also: a second dispute reason is refused (409), a non-party chat message (403).
//   D2 fallback   the buyer disputes, nobody arbitrates: after T2 the tick submits `fallback`:
//                 resolved, outputs [buyer V - F, fee F] on the indexer.
//   D3 amicable   the buyer disputes, then the merchant offers a partial refund of the DISPUTED coin
//                 (signs first, POST .../refund-offer) and the buyer co-signs it, no arbiter:
//                 refunded with the buyer's leg recorded, outputs [merchant, buyer, fee].
//
// The windows are shortened through DISPUTE_WINDOW_DAYS / ARBITRATION_DAYS. Needs the mutinynet
// test keys as JSON `{ funder, merchant, buyer, arbiter, owner }` (E2E_KEYS, default
// spike/.keys.json, gitignored). Spends about 6,000 sats plus fees.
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
import { composeChatMessage } from "@/lib/dispute-chat";
import type { ChatParties } from "@/lib/chat-chain";
import { EMPTY_CHAT, extendChat } from "@/lib/chat-view";
import { newBuyerKey } from "@/lib/checkout-key";
import {
  CONTRACT_DUST,
  buildSpend,
  connectSpendClient,
  cosignPartialRefund,
  presignPartialRefund,
  readContractCoin,
  submitArbitrate,
  submitDispute,
} from "@/lib/contract/spend";
import {
  verifyDisputeForArbiter,
  verifyMerchantPayment,
  verifyPaymentContract,
  type GatewayTiming,
  type VerifiedPayment,
} from "@/lib/contract/verify";
import { computeVerdictSplit } from "@/lib/verdict";
import { derivePubkey } from "@/lib/utils";
import { verifyPaymentEvent } from "@/lib/webhooks/sign";

const PG_PORT = 5438;
const APP_PORT = 3202;
const HOOK_PORT = 3203;
const APP = `http://localhost:${APP_PORT}`;
// This script signs for, and verifies evidence as, the gateway it starts (`currentAudience`).
process.env.APP_URL = APP;
const AMOUNT = 2_000;
// D3: the buyer gets 700 back; the merchant keeps 970 after the 330-sat gateway fee (dust floor).
const PARTIAL_BUYER_AMOUNT = 700;
// The buyer must dispute before T and the arbiter decide before T2: generous for a slow operator.
const DISPUTE_SEC = 300;
const ARBITRATION_SEC = 150;
const FEE_BPS = 100;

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

let operator: OperatorInfo;
let payoutAddress = "";
let refundAddress = "";
let feeAddress = "";

async function init() {
  operator = await getOperatorInfo();
  const operatorXOnly = hex.decode(operator.signerPubkey).slice(1);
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

/** The only variables of this shell the app's processes inherit (see e2e-happy-path.ts). */
const INHERITED_ENV =
  /^(PATH|PATHEXT|HOME|USERPROFILE|SYSTEMROOT|WINDIR|COMSPEC|TEMP|TMP|TMPDIR|APPDATA|LOCALAPPDATA|XDG_[A-Z_]+|PNPM_HOME|COREPACK_[A-Z_]+|NODE[A-Z_]*)$/i;
const inheritedEnv = (): NodeJS.ProcessEnv =>
  Object.fromEntries(
    Object.entries(process.env).filter(([name]) => INHERITED_ENV.test(name))
  ) as NodeJS.ProcessEnv;

async function startPostgres(): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), "antigone-pay-e2e-dispute-"));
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
  await pg.createDatabase("antigone_pay_e2e_dispute");
  return `postgresql://postgres:postgres@localhost:${PG_PORT}/antigone_pay_e2e_dispute`;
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
    // Its own build directory: `next dev` allows one server per distDir (e2e:happy uses `.next-e2e`).
    NEXT_DIST_DIR: ".next-e2e-dispute",
  };
  execSync("pnpm exec prisma migrate deploy", { stdio: "ignore", env });
  // `next dev` rewrites these two: put both back afterwards.
  for (const file of ["tsconfig.json", "next-env.d.ts"]) {
    if (!existsSync(file)) continue;
    const text = readFileSync(file, "utf8");
    cleanups.push(() => writeFileSync(file, text));
  }
  const logFile = join(tmpdir(), "antigone-pay-e2e-dispute-next.log");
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

/** The app's JSON, read loosely: the script checks what it needs with its own assertions. */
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
const view = async (p: { id: string }) => ok(await http("GET", `/api/pay/${p.id}`), "view");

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
  // The buyer's checkout: a fresh key, registered, the contract verified with the browser's code.
  const buyer = newBuyerKey();
  const registeredAt = nowSec();
  ok(
    await http("POST", `/api/pay/${created.id}/contract`, {
      json: { pubkey: buyer.pubkey, buyerRefundAddress: refundAddress },
      sign: buyer.privateKey,
    }),
    "register buyer"
  );
  const v = await view(created);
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
 * The buyer opens the dispute exactly as the receipt does (`useOpenDispute`): the coin is re-read
 * from the operator at the VERIFIED open script, the spend is built from the verified parameters
 * and the browser's own `disputeScript`, signed with the buyer's key, then the reason is posted.
 */
async function openDispute(p: Payment, reason: string) {
  const client = await connectSpendClient({ identity: SingleKey.fromHex(p.buyer.privateKey) });
  const { coinOutpoint } = await view(p);
  const { coin, at } = await readContractCoin(client, p.verified.derived, coinOutpoint);
  assert(at === "open", `${p.label}: the coin is at the open contract`);
  const outcome = await submitDispute(
    client,
    buildSpend("dispute", {
      params: p.verified.params,
      vtxo: coin,
      disputeScript: p.verified.derived.disputeScript,
    })
  );
  assert(outcome.kind === "submitted", `${p.label}: dispute submitted`);
  ok(
    await http("POST", `/api/pay/${p.id}/dispute`, {
      json: { reason, txid: outcome.txid },
      sign: p.buyer.privateKey,
    }),
    "dispute reason"
  );
  log(`${p.label}: dispute submitted ${outcome.txid}`);
  return outcome.txid;
}

/** The merchant's dashboard view of a payment, verified with the merchant's own code. */
async function merchantVerify(p: Payment, jar: Jar) {
  const detail = ok(
    await http("GET", `/api/merchant/payments/${p.id}`, { jar }),
    "merchant detail"
  );
  assert(detail.partialRefundSupported, `${p.label}: the contract has the partialRefund leaf`);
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
  return mine;
}

/** The first outputs of an Arkade transaction as the operator's indexer holds it. */
async function onChainOutputs(txid: string) {
  const client = await connectSpendClient();
  const [raw] = (await client.indexer!.getVirtualTxs([txid])).txs;
  const tx = Transaction.fromPSBT(base64.decode(raw), {
    allowUnknown: true,
    allowUnknownOutputs: true,
  });
  return Array.from({ length: tx.outputsLength }, (_, i) => {
    const out = tx.getOutput(i);
    return { script: hex.encode(out.script!), amount: Number(out.amount) };
  });
}

function assertPayouts(
  label: string,
  actual: { script: string; amount: number }[],
  expected: { script: string; amount: number }[]
) {
  // The SDK appends the extension output and the P2A anchor after the payouts.
  assert(
    actual.length === expected.length + 2,
    `${label}: ${actual.length} outputs on the indexer`
  );
  expected.forEach((e, i) => {
    assert(
      actual[i].script === e.script && actual[i].amount === e.amount,
      `${label}: output ${i} is ${JSON.stringify(actual[i])}, expected ${JSON.stringify(e)}`
    );
  });
}

// --- The dispute chat, as the three browsers do it ------------------------------------------------

const partiesOf = (p: Payment): ChatParties => ({
  merchant: merchant.pubkey,
  buyer: p.buyer.pubkey,
  arbiter: arbiter.pubkey,
});

/** Read, verify and decrypt the chat with `k`'s key (`useDisputeChat`). */
async function readChat(p: Payment, k: Key) {
  const view = await extendChat({
    paymentId: p.id,
    privateKey: k.privateKey,
    parties: partiesOf(p),
    view: EMPTY_CHAT,
    readPage: async (after) =>
      ok(
        await http("POST", `/api/chat/${p.id}/read`, {
          json: { pubkey: k.pubkey, after },
          sign: k.privateKey,
        }),
        "chat read"
      ),
  });
  assert(!view.hasGap, `${p.label}: the chat chain has no gap`);
  for (const line of view.lines) {
    assert(line.problem === null, `${p.label}: message ${line.id} verifies (${line.problem})`);
  }
  return {
    texts: view.lines.map((line) => line.text),
    tail: view.end.tailPrevHash,
    writable: view.writable,
  };
}

async function say(p: Payment, k: Key, text: string) {
  const { tail, writable } = await readChat(p, k);
  assert(writable, `${p.label}: the chat is writable`);
  const body = await composeChatMessage({
    paymentId: p.id,
    privateKey: k.privateKey,
    parties: partiesOf(p),
    plaintext: text,
    prevHash: tail,
  });
  ok(
    await http("POST", `/api/chat/${p.id}/messages`, { json: body, sign: k.privateKey }),
    "chat send"
  );
}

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
  const merchantJar = await signUpAndLogin(merchant, "e2e-merchant");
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

  const d1 = await newPayment("D1-arbitrate");
  const d2 = await newPayment("D2-fallback");
  const d3 = await newPayment("D3-amicable");
  for (const p of [d1, d2, d3]) {
    log(
      `${p.label}: funding ${AMOUNT} sats`,
      await funder.send({ address: p.verified.address, amount: AMOUNT })
    );
  }
  await untilStatus(d1, "paid");
  await untilStatus(d2, "paid");
  await untilStatus(d3, "paid");

  // D2: the buyer disputes and nobody arbitrates (its leg ends after T2, below).
  await openDispute(d2, "e2e: nobody will decide this one");
  await untilStatus(d2, "disputed");

  // D3: the buyer disputes; the parties settle it themselves (its leg runs right after D1's).
  await openDispute(d3, "e2e: the order was incomplete");
  await untilStatus(d3, "disputed");

  // D1: the buyer disputes; a second reason is refused.
  const disputeTxid = await openDispute(d1, "e2e: the order never arrived");
  await untilStatus(d1, "disputed");
  await webhook(d1, "payment.disputed");
  const again = await http("POST", `/api/pay/${d1.id}/dispute`, {
    json: { reason: "a second reason", txid: disputeTxid },
    sign: d1.buyer.privateKey,
  });
  assert(again.status === 409, `D1: a second dispute reason is refused (got ${again.status})`);
  log("D1: second dispute reason refused (409)");

  // D1: one message from each party, each readable by the other two, the chain clean.
  const stranger = newBuyerKey();
  const outsider = await composeChatMessage({
    paymentId: d1.id,
    privateKey: d1.buyer.privateKey,
    parties: partiesOf(d1),
    plaintext: "not mine to send",
    prevHash: (await readChat(d1, d1.buyer)).tail,
  });
  const refused = await http("POST", `/api/chat/${d1.id}/messages`, {
    json: { ...outsider, pubkey: stranger.pubkey },
    sign: stranger.privateKey,
  });
  assert(refused.status === 403, `D1: a non-party chat message is refused (got ${refused.status})`);
  log("D1: non-party chat message refused (403)");

  const lines: [Key, string][] = [
    [d1.buyer, "Buyer: the coffee never arrived."],
    [merchant, "Merchant: it shipped on Monday, here is the tracking number."],
    [arbiter, "Arbiter: please both confirm the delivery address."],
  ];
  for (const [k, text] of lines) await say(d1, k, text);
  for (const k of [d1.buyer, merchant, arbiter]) {
    const { texts } = await readChat(d1, k);
    assert(
      JSON.stringify(texts) === JSON.stringify(lines.map(([, t]) => t)),
      `D1: ${k.pubkey.slice(0, 8)} decrypts all three messages (${JSON.stringify(texts)})`
    );
  }
  log("D1: three messages exchanged, verified and decrypted by all three parties");

  // D1: the arbiter verifies the dispute in its own browser, splits 70/30 and signs `arbitrate`.
  const detail = ok(
    await http("GET", `/api/admin/disputes/${d1.id}`, { jar: adminJar }),
    "admin dispute"
  );
  const checked = await verifyDisputeForArbiter({
    params: detail.contractParams,
    address: detail.contractAddress,
    contractVersion: detail.contractVersion,
    paymentId: detail.id,
    reference: detail.reference,
    nonce: detail.nonce,
    arbiterPubkey: arbiter.pubkey,
    operator,
    expected: { amount: detail.amount, fee: detail.fee },
  });
  assert(
    checked.ok,
    `D1: arbiter verification ${JSON.stringify(!checked.ok && checked.mismatches)}`
  );
  const arbiterClient = await connectSpendClient({
    identity: SingleKey.fromHex(arbiter.privateKey),
  });
  const { coin, at } = await readContractCoin(arbiterClient, checked.derived, detail.coinOutpoint);
  assert(at === "disputed", "D1: the coin is at the disputed contract");
  const buyerShare = Math.floor((coin.value - checked.params.fee) * 0.3);
  const split = computeVerdictSplit({
    value: coin.value,
    fee: checked.params.fee,
    dust: CONTRACT_DUST,
    buyerAmount: buyerShare,
    amount: checked.params.amount,
  });
  const spend = buildSpend("arbitrate", {
    params: checked.params,
    vtxo: coin,
    at,
    split: { merchantShare: split.merchant },
  });
  const verdict = await submitArbitrate(arbiterClient, spend);
  assert(verdict.kind === "submitted", "D1: the verdict is submitted");
  ok(
    await http("POST", `/api/admin/disputes/${d1.id}/verdict`, {
      jar: adminJar,
      json: { buyerAmount: split.buyer, txid: verdict.txid },
      sign: arbiter.privateKey,
    }),
    "verdict record"
  );
  log(`D1: verdict ${split.merchant}/${split.buyer}/${split.fee} submitted ${verdict.txid}`);

  const resolved1 = await untilStatus(d1, "resolved");
  assert(resolved1.txids.includes(verdict.txid), "D1: the watcher recorded the arbitrate txid");
  assertPayouts("D1", await onChainOutputs(verdict.txid), [
    { script: checked.params.merchantScript, amount: split.merchant },
    { script: checked.params.buyerRefundScript, amount: split.buyer },
    { script: checked.params.feeScript, amount: split.fee },
  ]);
  await webhook(d1, "payment.resolved");
  log("D1: resolved by arbitrate, outputs [merchant, buyer, fee] confirmed on the indexer");

  // D3: the merchant verifies the contract in its own code, offers a partial refund of the disputed
  // coin and signs first; the buyer rebuilds it from its own verified view and co-signs. No arbiter.
  {
    const mine = await merchantVerify(d3, merchantJar);
    const merchantClient = await connectSpendClient();
    const seen = await view(d3);
    const { coin: disputedCoin, at: where } = await readContractCoin(
      merchantClient,
      mine.derived,
      seen.coinOutpoint
    );
    assert(where === "disputed", "D3: the coin is at the disputed contract");
    const merchantShare = disputedCoin.value - mine.params.fee - PARTIAL_BUYER_AMOUNT;
    const half = await presignPartialRefund(
      merchantClient,
      buildSpend("partialRefund", {
        params: mine.params,
        vtxo: disputedCoin,
        at: where,
        split: { merchantShare },
      }),
      SingleKey.fromHex(merchant.privateKey)
    );
    ok(
      await http("POST", `/api/merchant/payments/${d3.id}/refund-offer`, {
        jar: merchantJar,
        json: { merchantShare, ...half },
        sign: merchant.privateKey,
      }),
      "store refund offer"
    );
    const offerSeen = await view(d3);
    assert(
      offerSeen.refundOffer?.merchantShare === merchantShare,
      "D3: the receipt sees the offer"
    );
    const offer = ok(await http("GET", `/api/pay/${d3.id}/refund-offer`), "get refund offer");
    const buyerClient = await connectSpendClient();
    const fresh = await readContractCoin(buyerClient, d3.verified.derived, offerSeen.coinOutpoint);
    const { arkTxid } = await cosignPartialRefund(
      buyerClient,
      buildSpend("partialRefund", {
        params: d3.verified.params,
        vtxo: fresh.coin,
        at: fresh.at,
        split: { merchantShare: offer.merchantShare },
      }),
      { psbt: offer.psbt, checkpoints: offer.checkpoints },
      SingleKey.fromHex(d3.buyer.privateKey),
      d3.verified.params.merchantPk
    );
    log("D3: partial refund of the disputed coin finalized", arkTxid);
    const settled = await untilStatus(d3, "refunded");
    assert(settled.txids.includes(arkTxid), "D3: the watcher recorded the partial refund txid");
    assert(
      settled.refundedAmount === PARTIAL_BUYER_AMOUNT,
      `D3: refundedAmount ${settled.refundedAmount} is the buyer's leg`
    );
    const p3 = d3.verified.params;
    assertPayouts("D3", await onChainOutputs(arkTxid), [
      { script: p3.merchantScript, amount: merchantShare },
      { script: p3.buyerRefundScript, amount: PARTIAL_BUYER_AMOUNT },
      { script: p3.feeScript, amount: p3.fee },
    ]);
    const event = await webhook(d3, "payment.refunded");
    assert(
      event.data.refundAmount === PARTIAL_BUYER_AMOUNT,
      "D3: payment.refunded has refundAmount"
    );
    log("D3: refunded by agreement, outputs [merchant, buyer, fee] confirmed on the indexer");
  }

  // D2: after T2 nobody arbitrated: the tick falls back.
  const arbitrateBy = d2.verified.params.arbitrateBy;
  if (nowSec() < arbitrateBy + 5) {
    log(`D2: waiting ${arbitrateBy + 5 - nowSec()} s for T2`);
    await sleep((arbitrateBy + 5 - nowSec()) * 1000);
  }
  const resolved2 = await untilStatus(d2, "resolved");
  const fallbackTxid = resolved2.txids.at(-1)!;
  const p2 = d2.verified.params;
  assertPayouts("D2", await onChainOutputs(fallbackTxid), [
    { script: p2.buyerRefundScript, amount: AMOUNT - p2.fee },
    { script: p2.feeScript, amount: p2.fee },
  ]);
  log(`D2: resolved by fallback ${fallbackTxid}, outputs [buyer V - F, fee F] confirmed`);

  log(`all legs green: D1 ${verdict.txid}, D2 ${fallbackTxid}, D3 refunded by agreement`);
}

void (async () => {
  let failed = false;
  try {
    await main();
    log("e2e:dispute GREEN");
  } catch (error) {
    failed = true;
    console.error(error);
  } finally {
    await cleanUp();
  }
  process.exit(failed ? 1 : 0);
})();
