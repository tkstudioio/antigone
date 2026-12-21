// Spike: pay a payment with Lightning from the buyer's browser, on mutinynet (`pnpm spike:lightning`).
//
// The idea under test: the buyer's browser runs a Lightning -> Arkade swap into the buyer's OWN
// Arkade wallet (the key derived from the receipt code), then sends exactly the payment amount to
// the verified contract address. This script exercises that with `@arkade-os/swap` (the solver
// network over Nostr, pinned 0.1.22 because it is the last release on the repo's @arkade-os/sdk
// 0.5.20), with no server of ours involved. Nothing here touches the app, only `src/lib` is imported.
//
// Steps (each timed, each isolated so one failure does not stop the next):
//   a  reachability: operator /v1/info, the solver registry, the Nostr relay, the legacy Boltz API
//   b  a buyer wallet from a fresh receipt code; its address is compared with walletAddressForKey
//   c  quote + receive for several amounts: invoice, payer fee, expiry, refund locktime, record shape
//   d  an automated payer: the Mutinynet faucet's Lightning API (needs FAUCET_TOKEN, a GitHub login
//      token from the faucet site; no token = skipped, nothing is bypassed). Otherwise the invoice is
//      printed and SPIKE_WAIT_SECONDS seconds are spent waiting for an external payer.
//   e  if a swap is paid and claimed: the coins received, then `wallet.send` of the exact amount to a
//      throwaway address, read back through a second wallet; a send that leaves sub-dust change
//   f  reload simulation: a second client on the same wallet + repository, and one on an empty one
//
// Spends: nothing unless a swap is paid by someone (the payer pays; the buyer wallet only moves sats
// it received, a few thousand at most). Fresh keys are used; E2E_KEYS is not needed.
//
// Environment: SPIKE_AMOUNTS (comma list, default 330,1000,2000,10000), SPIKE_PAY_AMOUNT (the one
// that gets the printed invoice and the optional payer, default 2000), SPIKE_WAIT_SECONDS (default 0),
// FAUCET_TOKEN (optional), SPIKE_OUT (result file, default <tmp>/spike-lightning-result.json).
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  InMemoryContractRepository,
  InMemoryWalletRepository,
  SingleKey,
  Wallet,
} from "@arkade-os/sdk";
import { InMemoryAssetSwapRepository, createSwapClient, type SwapClient } from "@arkade-os/swap";
import { decode } from "light-bolt11-decoder";
import { OPERATOR_URL, getOperatorInfo, type OperatorInfo } from "@/lib/ark/operator";
import { newReceiptCode, receiptKeyFromCode } from "@/lib/receipt-code";
import { walletAddressForKey } from "@/lib/refund-wallet";

const T0 = Date.now();
const log = (msg: string, extra?: unknown) =>
  console.log(
    `[${((Date.now() - T0) / 1000).toFixed(1).padStart(6)}s] ${msg}${
      extra === undefined ? "" : " " + safeJson(extra)
    }`
  );

function safeJson(value: unknown, space?: number): string {
  return JSON.stringify(value, (_k, v) => (typeof v === "bigint" ? `${v}n` : v), space);
}

const errText = (e: unknown): string =>
  e instanceof Error
    ? `${e.name}: ${e.message}${e.cause ? ` (cause: ${errText(e.cause)})` : ""}`
    : String(e);

const AMOUNTS = (process.env.SPIKE_AMOUNTS ?? "330,1000,2000,10000")
  .split(",")
  .map((s) => BigInt(s.trim()));
// Quote-only probes of the limits (registry: min 330, max 5,000,000): the exact refusal text.
const LIMIT_AMOUNTS = (process.env.SPIKE_LIMIT_AMOUNTS ?? "100,329,5000001")
  .split(",")
  .map((s) => BigInt(s.trim()));
const PAY_AMOUNT = BigInt(process.env.SPIKE_PAY_AMOUNT ?? "2000");
const WAIT_SECONDS = Number(process.env.SPIKE_WAIT_SECONDS ?? "0");
const FAUCET_TOKEN = process.env.FAUCET_TOKEN;
const OUT = process.env.SPIKE_OUT ?? join(tmpdir(), "spike-lightning-result.json");
const RELAY = "wss://nostr.arkade.sh";
const REGISTRY = "https://arkade-os.github.io/solver-registry/mutinynet.json";
const LEGACY_BOLTZ = "https://api.boltz.mutinynet.arkade.sh/v2/swap/reverse";

type Result = Record<string, unknown>;
const summary: Result = { startedAt: new Date().toISOString(), steps: {} };
const steps = summary.steps as Result;

/** Times a step, records its value or its error under `name`, never throws. */
async function step<T>(name: string, fn: () => Promise<T>): Promise<T | undefined> {
  const t = Date.now();
  try {
    const value = await fn();
    steps[name] = { ok: true, ms: Date.now() - t, value };
    log(`${name}: ok (${Date.now() - t} ms)`, value);
    return value;
  } catch (e) {
    steps[name] = { ok: false, ms: Date.now() - t, error: errText(e) };
    log(`${name}: FAILED (${Date.now() - t} ms) ${errText(e)}`);
    return undefined;
  }
}

async function timedFetch(url: string, init?: RequestInit) {
  const t = Date.now();
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(20_000) });
  const text = await res.text();
  return { status: res.status, ms: Date.now() - t, text };
}

function openRelay(url: string): Promise<{ connectMs: number }> {
  return new Promise((resolve, reject) => {
    const t = Date.now();
    const ws = new WebSocket(url);
    const timer = setTimeout(() => {
      ws.close();
      reject(new Error("relay connect timeout (15 s)"));
    }, 15_000);
    ws.onopen = () => {
      clearTimeout(timer);
      ws.close();
      resolve({ connectMs: Date.now() - t });
    };
    ws.onerror = (ev) => {
      clearTimeout(timer);
      reject(
        new Error(`relay error: ${(ev as { message?: string }).message ?? "websocket error"}`)
      );
    };
  });
}

/** Field names that look like a deadline, a fee or an expiry, found anywhere in a value. */
function interestingFields(value: unknown, path = "$", out: Record<string, unknown> = {}) {
  if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const p = `${path}.${k}`;
      if (
        /lock|expir|fee|deadline|until|timeout|delay|valid|refund/i.test(k) &&
        typeof v !== "object"
      ) {
        out[p] = typeof v === "bigint" ? `${v}n` : v;
      }
      if (v && typeof v === "object") interestingFields(v, p, out);
    }
  }
  return out;
}

/** Keys and sizes of a record, long strings shortened, secrets redacted. */
function shapeOf(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === "string") return `string(${value.length})`;
  if (typeof value === "bigint") return "bigint";
  if (typeof value !== "object") return typeof value;
  if (depth > 4) return "…";
  if (Array.isArray(value)) return value.slice(0, 3).map((v) => shapeOf(v, depth + 1));
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([k, v]) => [
      k,
      /preimage|secret|salt|privkey|private/i.test(k)
        ? `REDACTED ${typeof v === "string" ? `string(${v.length})` : typeof v}`
        : shapeOf(v, depth + 1),
    ])
  );
}

function redact(value: unknown): unknown {
  return JSON.parse(safeJson(value, 0), (k, v) =>
    /preimage|secret|salt|privkey|private/i.test(k) ? "REDACTED" : v
  );
}

function decodeInvoice(bolt11: string) {
  const d = decode(bolt11);
  const sec = (name: string) =>
    d.sections.find((s) => s.name === name) as { value?: unknown } | undefined;
  const msat = sec("amount")?.value;
  const timestamp = Number(sec("timestamp")?.value);
  const expiry = Number(sec("expiry")?.value ?? 3600);
  return {
    amountSat: msat === undefined ? null : Number(BigInt(String(msat)) / BigInt(1000)),
    paymentHash: String(sec("payment_hash")?.value ?? ""),
    timestamp,
    expirySeconds: expiry,
    expiresAtIso: new Date((timestamp + expiry) * 1000).toISOString(),
  };
}

async function buildWallet(privateKey: string): Promise<Wallet> {
  return Wallet.create({
    identity: SingleKey.fromHex(privateKey),
    service: { operatorUrl: OPERATOR_URL },
    storage: {
      walletRepository: new InMemoryWalletRepository(),
      contractRepository: new InMemoryContractRepository(),
    },
  });
}

const updates: { t: number; swap: string; outcome: string; detail: unknown }[] = [];
function watch(client: SwapClient, label: string) {
  return client.onUpdate(({ swap, outcome, detail }) => {
    updates.push({ t: Date.now() - T0, swap: swap.id, outcome, detail: redact(detail) });
    log(`onUpdate[${label}] ${swap.id.slice(0, 18)}… outcome=${outcome}`, redact(detail));
  });
}

async function main() {
  // ---- a. reachability ----
  let operator: OperatorInfo | undefined;
  await step("a_operator", async () => {
    const raw = await timedFetch(`${OPERATOR_URL}/v1/info`);
    operator = await getOperatorInfo();
    const body = JSON.parse(raw.text) as Record<string, unknown>;
    return {
      status: raw.status,
      ms: raw.ms,
      network: operator.network,
      dust: operator.dust,
      exitDelay: operator.exitDelay,
      signerKeyPresent: Boolean(operator.signerPubkey),
      version: body.version,
    };
  });
  await step("a_registry", async () => {
    const raw = await timedFetch(REGISTRY);
    const json = JSON.parse(raw.text) as { markets?: Record<string, unknown>[] } & Record<
      string,
      unknown
    >;
    const markets = (json.markets ?? []) as Record<string, unknown>[];
    return {
      status: raw.status,
      ms: raw.ms,
      topLevelKeys: Object.keys(json),
      lightningMarkets: markets.filter((m) => JSON.stringify(m).includes("lightning")),
      executorMentioned: /executor/i.test(raw.text),
    };
  });
  await step("a_relay", () => openRelay(RELAY));
  await step("a_boltz_legacy", async () => {
    try {
      const raw = await timedFetch(LEGACY_BOLTZ, { method: "POST", body: "{}" });
      return { status: raw.status, ms: raw.ms, body: raw.text.slice(0, 200) };
    } catch (e) {
      throw new Error(errText(e));
    }
  });
  if (!operator) {
    log("operator unreachable, cannot continue");
    return;
  }

  // ---- b. buyer wallet ----
  const paymentId = `pay_${randomBytes(16).toString("hex")}`;
  const code = newReceiptCode();
  const key = receiptKeyFromCode(code, paymentId);
  const wallet = await buildWallet(key.privateKey);
  await step("b_wallet", async () => {
    const address = await wallet.getAddress();
    const expected = walletAddressForKey(key.pubkey, operator!);
    return {
      paymentId,
      pubkey: key.pubkey,
      address,
      walletAddressForKey: expected,
      equal: address === expected,
    };
  });

  // ---- c. quotes and receives ----
  const repository = new InMemoryAssetSwapRepository();
  const client = createSwapClient({ wallet, repository });
  const unsub = watch(client, "main");
  await step("c_ready", async () => {
    await client.ready;
    return "ready";
  });

  type Pending = { amount: bigint; swapId: string; bolt11: string };
  const pending: Pending[] = [];
  const perAmount: Result[] = [];
  for (const amount of AMOUNTS) {
    const row: Result = { amount: Number(amount) };
    perAmount.push(row);
    // Quote alone (nothing is persisted or funded; the invoice shown in a quote is not safe to pay).
    const tq = Date.now();
    try {
      const q = await client.quote({ via: "lightning", amount, amountOn: "take" });
      row.quote = {
        ms: Date.now() - tq,
        give: q.give,
        take: q.take,
        fee: q.fee,
        expiresAt: q.expiresAt,
        expiresInSec: q.expiresAt - Math.floor(Date.now() / 1000),
        refundLocktime: q.refundLocktime,
        refundLocktimeInSec: q.refundLocktime
          ? q.refundLocktime - Math.floor(Date.now() / 1000)
          : null,
        solver: q.solver,
        market: q.market,
        deadlineLikeFields: interestingFields(q),
      };
      log(`c_quote ${amount}`, row.quote);
    } catch (e) {
      row.quoteError = errText(e);
      log(`c_quote ${amount} FAILED ${errText(e)}`);
    }
    // The real receive (quote + accept: the claim secret is persisted before the invoice returns).
    const tr = Date.now();
    try {
      const r = await client.receive({ via: "lightning", amount });
      const bolt11 = r.artifact.bolt11;
      const inv = decodeInvoice(bolt11);
      row.receive = {
        ms: Date.now() - tr,
        swapId: r.id,
        outcome: r.outcome,
        bolt11,
        invoice: inv,
        payerFeeSat: inv.amountSat === null ? null : inv.amountSat - Number(amount),
        give: r.give,
        take: r.take,
        fee: r.fee,
        refundLocktime: r.refundLocktime,
        refundLocktimeInSec: r.refundLocktime
          ? r.refundLocktime - Math.floor(Date.now() / 1000)
          : null,
        expiresAt: r.expiresAt,
        offlineClaim: r.offlineClaim ?? null,
        lock: r.lock,
        deadlineLikeFields: interestingFields(r),
        swapKeys: Object.keys(r),
      };
      pending.push({ amount, swapId: r.id, bolt11 });
      log(`c_receive ${amount}`, { ...(row.receive as Result), bolt11: bolt11.slice(0, 40) + "…" });
    } catch (e) {
      row.receiveError = errText(e);
      log(`c_receive ${amount} FAILED ${errText(e)}`);
    }
  }
  steps.c_amounts = perAmount;
  const limits: Result[] = [];
  for (const amount of LIMIT_AMOUNTS) {
    try {
      const q = await client.quote({ via: "lightning", amount, amountOn: "take" });
      limits.push({ amount: Number(amount), unexpectedlyQuoted: { give: q.give, fee: q.fee } });
    } catch (e) {
      const err = e as { name?: string; code?: string };
      limits.push({ amount: Number(amount), error: errText(e), name: err.name, code: err.code });
    }
  }
  steps.c_limits = limits;
  log("c_limits", limits);

  // Record shape: the persisted swap record, preimage redacted.
  await step("c_record_shape", async () => {
    const page = await repository.getSwapRecordsPage({ limit: 50 } as never);
    const items = (page as { items?: unknown[] }).items ?? (page as unknown as unknown[]);
    const first = (items as Record<string, unknown>[])[0];
    const flat = JSON.stringify(first ?? {}, (_k, v) => (typeof v === "bigint" ? `${v}n` : v));
    const preimageKeys = Object.keys(first ?? {}).filter((k) => /preimage|secret|salt/i.test(k));
    return {
      count: (items as unknown[]).length,
      keys: Object.keys(first ?? {}),
      shape: shapeOf(first),
      approxBytes: flat.length,
      preimageKeys,
      containsPreimageHex: preimageKeys.length > 0,
      redacted: redact(first),
    };
  });

  // ---- d. paying ----
  const target = pending.find((p) => p.amount === PAY_AMOUNT) ?? pending[0];
  let paid = false;
  let payAt = 0;
  if (target) {
    log(`PAY THIS INVOICE (${target.amount} sat received, mutinynet):\n${target.bolt11}`);
    if (FAUCET_TOKEN) {
      await step("d_faucet_pay", async () => {
        const raw = await timedFetch("https://faucet.mutinynet.com/api/lightning", {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${FAUCET_TOKEN}` },
          body: JSON.stringify({ bolt11: target.bolt11 }),
        });
        if (raw.status >= 400)
          throw new Error(`faucet HTTP ${raw.status}: ${raw.text.slice(0, 300)}`);
        paid = true;
        payAt = Date.now();
        return { status: raw.status, ms: raw.ms, body: raw.text.slice(0, 300) };
      });
    } else {
      steps.d_faucet_pay = {
        skipped: true,
        reason:
          "faucet.mutinynet.com/api/lightning needs Authorization: Bearer <GitHub login token> (or an L402 credential, which is paid); FAUCET_TOKEN not set",
      };
      log("d_faucet_pay: skipped (no FAUCET_TOKEN)");
    }
  }

  // ---- f. reload simulation (before waiting, while the swaps are pending) ----
  await step("f_reload_same_repo", async () => {
    const client2 = createSwapClient({ wallet, repository });
    const seen: string[] = [];
    const u = client2.onUpdate(({ swap, outcome }) =>
      seen.push(`${swap.id.slice(0, 18)}:${outcome}`)
    );
    await client2.ready;
    const swaps = await client2.swaps();
    u();
    await client2[Symbol.asyncDispose]();
    return {
      listed: swaps.length,
      outcomes: swaps.map((s) => ({
        id: s.id.slice(0, 18),
        outcome: s.outcome,
        take: s.take.amount,
      })),
      replayedOnUpdate: seen,
      expected: pending.length,
    };
  });
  await step("f_reload_copied_record", async () => {
    // What a browser reload with a persisted record does: a NEW repository holding a copy of the
    // stored records (as IndexedDB would after a reload), a new client on the same wallet key.
    const copy = new InMemoryAssetSwapRepository();
    const page = await repository.getSwapRecordsPage({ limit: 50 } as never);
    const items = ((page as { items?: unknown[] }).items ?? []) as never[];
    for (const rec of items) await copy.saveSwapRecord(rec);
    const client4 = createSwapClient({ wallet, repository: copy });
    await client4.ready;
    const swaps = await client4.swaps();
    await client4[Symbol.asyncDispose]();
    return { copied: items.length, listed: swaps.length, outcomes: swaps.map((s) => s.outcome) };
  });
  await step("f_reload_empty_repo", async () => {
    const client3 = createSwapClient({ wallet, repository: new InMemoryAssetSwapRepository() });
    await client3.ready;
    const swaps = await client3.swaps();
    await client3[Symbol.asyncDispose]();
    return { listed: swaps.length, note: "same wallet key, fresh empty repository" };
  });

  // ---- d (cont.) wait for an external payer ----
  if (target && WAIT_SECONDS > 0) {
    log(`waiting up to ${WAIT_SECONDS}s for the invoice to be paid and claimed`);
    const deadline = Date.now() + WAIT_SECONDS * 1000;
    let claimedAt = 0;
    let firstFunded = 0;
    while (Date.now() < deadline) {
      const swaps = await client.swaps();
      const mine = swaps.find((s) => s.id === target.swapId);
      if (mine && ["funded", "claimed"].includes(mine.outcome) && !firstFunded)
        firstFunded = Date.now();
      if (mine?.outcome === "claimed") {
        claimedAt = Date.now();
        paid = true;
        break;
      }
      if (mine && ["failed", "lapsed", "refunded", "needs_recovery"].includes(mine.outcome)) {
        log(`swap ended: ${mine.outcome} ${mine.failure ?? ""}`);
        break;
      }
      await new Promise((r) => setTimeout(r, 2000));
    }
    summary.timing = {
      payToFirstFundedMs: payAt && firstFunded ? firstFunded - payAt : null,
      payToClaimedMs: payAt && claimedAt ? claimedAt - payAt : null,
      waitedMs: Date.now() - (deadline - WAIT_SECONDS * 1000),
    };
  }

  // ---- e. after a paid + claimed swap ----
  const claimed =
    (await client.swaps()).find((s) => s.id === target?.swapId)?.outcome === "claimed";
  if (target && claimed) {
    const coins = await step("e_coins", async () => {
      const vtxos = await wallet.getVtxos();
      const balance = await wallet.getBalance();
      return { balance, coins: vtxos.map((v) => ({ value: v.value, txid: v.txid, vout: v.vout })) };
    });
    const throwKey = randomBytes(32).toString("hex");
    const throwWallet = await buildWallet(throwKey);
    const throwAddress = await throwWallet.getAddress();
    await step("e_send_exact", async () => {
      const txid = await wallet.send({ address: throwAddress, amount: Number(target.amount) });
      await new Promise((r) => setTimeout(r, 3000));
      const remaining = await wallet.getBalance();
      const dest = await throwWallet.getVtxos();
      return {
        txid,
        remaining,
        destCoins: dest.map((v) => ({ value: v.value, txid: v.txid })),
        outputEqualsAmount: dest.some((v) => v.value === Number(target.amount)),
      };
    });
    await step("e_send_subdust_change", async () => {
      const total = (await wallet.getBalance()).available;
      if (total <= 0) return { skipped: "nothing left to try with" };
      const dustAmount = total - 100; // would leave 100 sats of change, below dust (330)
      if (dustAmount <= 0) return { skipped: `balance ${total} too small` };
      try {
        const txid = await wallet.send({ address: throwAddress, amount: dustAmount });
        return { unexpectedSuccess: txid, amount: dustAmount };
      } catch (e) {
        return { amount: dustAmount, balance: total, error: errText(e) };
      }
    });
    void coins;
  } else {
    steps.e_skipped = {
      reason: target
        ? "the invoice was not paid (no automated payer without FAUCET_TOKEN, no external payer within SPIKE_WAIT_SECONDS)"
        : "no receive could be created",
    };
  }

  unsub();
  await client[Symbol.asyncDispose]().catch(() => {});
  await wallet.dispose().catch(() => {});
  summary.paid = paid;
  summary.updates = updates;
}

main()
  .catch((e) => {
    summary.fatal = errText(e);
    log(`FATAL ${errText(e)}`);
  })
  .finally(() => {
    summary.finishedAt = new Date().toISOString();
    summary.totalMs = Date.now() - T0;
    const json = safeJson(summary, 2);
    writeFileSync(OUT, json);
    console.log("\n===== SUMMARY =====");
    console.log(json);
    console.log(`\nresult written to ${OUT}`);
    process.exit(0);
  });
