// Spike: send sats from an Arkade wallet to a Lightning invoice, on mutinynet
// (`pnpm spike:lightning:out`). The outbound twin of `spike-lightning.ts`.
//
// Two wallets: a RECEIVER (fresh key every run) that mints Lightning invoices with the swap
// client's `receive`, and a SENDER that pays them with `quote({ give, to: bolt11 })` + `accept`.
// The sender's key and swap records live in a state file (SPIKE_STATE), so a funded sender and an
// unfinished swap survive between runs (a failed swap is refundable only from its record).
//
// Steps (each timed and isolated):
//   a  wallets; the sender's address and balance (fund it by sending sats to that address)
//   b  receiver invoices for SPIKE_AMOUNTS; sender quotes for each: give, take, fee, expiry,
//      refund locktime. Quotes need no balance.
//   c  limits: quotes for invoices just outside the market's range
//   d  accept with an empty wallet (expected: InsufficientFunds, nothing stored)
//   e  with a funded sender: pay SPIKE_PAY_AMOUNT's invoice, time every outcome, read both
//      balances; then the swaps left in the state file are listed (a resumed client drives them)
//   f  SPIKE_FAIL=1 with a funded sender: pay an invoice whose receiver client is disposed (it
//      can never be claimed), to see what a stuck payment does and how the refund comes back
//
// Spends: nothing unless the sender is funded; then SPIKE_PAY_AMOUNT + fee (and again for f).
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  InMemoryContractRepository,
  InMemoryWalletRepository,
  SingleKey,
  Wallet,
} from "@arkade-os/sdk";
import {
  InMemoryAssetSwapRepository,
  btcOn,
  createSwapClient,
  type SwapClient,
} from "@arkade-os/swap";
import { decode } from "light-bolt11-decoder";
import { OPERATOR_URL } from "@/lib/ark/operator";
import { LocalSwapRepository } from "@/lib/lightning/store";

const T0 = Date.now();
const safeJson = (value: unknown, space?: number) =>
  JSON.stringify(value, (_k, v) => (typeof v === "bigint" ? Number(v) : v), space);
const log = (msg: string, extra?: unknown) =>
  console.log(
    `[${((Date.now() - T0) / 1000).toFixed(1).padStart(6)}s] ${msg}${
      extra === undefined ? "" : " " + safeJson(extra)
    }`
  );
const errText = (e: unknown): string =>
  e instanceof Error
    ? `${e.name}: ${e.message}${e.cause ? ` (cause: ${errText(e.cause)})` : ""}`
    : String(e);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const nowSec = () => Math.floor(Date.now() / 1000);

const AMOUNTS = (process.env.SPIKE_AMOUNTS ?? "330,1000,2000,10000,100000")
  .split(",")
  .map((s) => BigInt(s.trim()));
const PAY_AMOUNT = BigInt(process.env.SPIKE_PAY_AMOUNT ?? "1000");
const WAIT_SECONDS = Number(process.env.SPIKE_WAIT_SECONDS ?? "180");
const FAIL = process.env.SPIKE_FAIL === "1";
const STATE = process.env.SPIKE_STATE ?? join(tmpdir(), "spike-lightning-out-state.json");
const OUT = process.env.SPIKE_OUT ?? join(tmpdir(), "spike-lightning-out-result.json");

type State = { senderKey: string; storage: Record<string, string> };
const state: State = existsSync(STATE)
  ? (JSON.parse(readFileSync(STATE, "utf8")) as State)
  : { senderKey: process.env.SPIKE_SENDER_KEY ?? randomBytes(32).toString("hex"), storage: {} };
const saveState = () => writeFileSync(STATE, JSON.stringify(state));
saveState();
/** The app's own repository over a file: what the browser keeps in localStorage. */
const fileStorage = {
  getItem: (key: string) => state.storage[key] ?? null,
  setItem: (key: string, value: string) => {
    state.storage[key] = value;
    saveState();
  },
  removeItem: (key: string) => {
    delete state.storage[key];
    saveState();
  },
};

const summary: Record<string, unknown> = { startedAt: new Date().toISOString(), steps: {} };
const steps = summary.steps as Record<string, unknown>;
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

const buildWallet = (privateKey: string) =>
  Wallet.create({
    identity: SingleKey.fromHex(privateKey),
    service: { operatorUrl: OPERATOR_URL },
    storage: {
      walletRepository: new InMemoryWalletRepository(),
      contractRepository: new InMemoryContractRepository(),
    },
  });

function invoiceSats(bolt11: string): number | null {
  const section = decode(bolt11).sections.find((s) => s.name === "amount") as
    { value?: string } | undefined;
  return section?.value === undefined ? null : Number(BigInt(section.value) / BigInt(1000));
}

const updates: { t: number; who: string; swap: string; outcome: string; detail: unknown }[] = [];
const watch = (client: SwapClient, who: string) =>
  client.onUpdate(({ swap, outcome, detail }) => {
    updates.push({ t: Date.now() - T0, who, swap: swap.id, outcome, detail });
    log(`onUpdate[${who}] ${swap.id.slice(0, 18)}… ${outcome}`, {
      detail,
      failure: swap.failure,
      blockedReason: swap.blockedReason,
    });
  });

async function waitFor(client: SwapClient, swapId: string, done: string[], seconds: number) {
  const deadline = Date.now() + seconds * 1000;
  let last = "";
  while (Date.now() < deadline) {
    const swap = (await client.swaps()).find((s) => s.id === swapId);
    if (swap && swap.outcome !== last) last = swap.outcome;
    if (swap && done.includes(swap.outcome)) return swap;
    await sleep(1000);
  }
  return (await client.swaps()).find((s) => s.id === swapId);
}

async function main() {
  // ---- a. wallets ----
  const sender = await buildWallet(state.senderKey);
  const receiver = await buildWallet(randomBytes(32).toString("hex"));
  const senderClient = createSwapClient({
    wallet: sender,
    repository: new LocalSwapRepository("spike-out", fileStorage),
  });
  const receiverClient = createSwapClient({
    wallet: receiver,
    repository: new InMemoryAssetSwapRepository(),
  });
  watch(senderClient, "sender");
  watch(receiverClient, "receiver");
  const start = await step("a_wallets", async () => {
    await Promise.all([senderClient.ready, receiverClient.ready]);
    const info = await sender.getOperatorInfo();
    return {
      stateFile: STATE,
      senderAddress: await sender.getAddress(),
      senderBalance: await sender.getBalance(),
      network: info.network,
      resumedSwaps: (await senderClient.swaps()).map((s) => ({
        id: s.id,
        outcome: s.outcome,
        give: s.give.amount,
        take: s.take.amount,
        refundLocktimeInSec: s.refundLocktime ? s.refundLocktime - nowSec() : null,
        failure: s.failure,
        blockedReason: s.blockedReason,
      })),
      markets: (await senderClient.markets()).filter((m) => m.key.includes("bolt11")),
    };
  });
  if (!start) return;
  const network = start.network as Parameters<typeof btcOn>[1];
  const BTC = btcOn("arkade", network);
  const available = start.senderBalance.available;

  // ---- b. invoices and quotes ----
  const invoices = new Map<bigint, string>();
  const rows: Record<string, unknown>[] = [];
  for (const amount of AMOUNTS) {
    const row: Record<string, unknown> = { receiverTakes: amount };
    rows.push(row);
    try {
      const r = await receiverClient.receive({ via: "lightning", amount });
      const bolt11 = r.artifact.bolt11;
      const invoice = invoiceSats(bolt11);
      invoices.set(amount, bolt11);
      row.invoiceSats = invoice;
      const t = Date.now();
      const q = await senderClient.quote({ to: bolt11 });
      row.quote = {
        ms: Date.now() - t,
        give: q.give.amount,
        take: q.take.amount,
        fee: q.fee.amount,
        feeAsset: q.fee.asset,
        feeOverInvoice: invoice === null ? null : Number(q.give.amount) - invoice,
        cardFormula: invoice === null ? null : 50 + Math.ceil((invoice * 30) / 10_000),
        expiresInSec: q.expiresAt - nowSec(),
        refundLocktimeInSec: q.refundLocktime ? q.refundLocktime - nowSec() : null,
        market: q.market,
      };
    } catch (e) {
      row.error = errText(e);
    }
    log(`b_quote ${amount}`, row);
  }
  steps.b_quotes = rows;

  // ---- c. limits (the receive market allows 330..5,000,000 for what the receiver takes) ----
  await step("c_limits", async () => {
    const out: Record<string, unknown>[] = [];
    for (const take of [BigInt(4_999_000), BigInt(5_000_000)]) {
      try {
        const r = await receiverClient.receive({ via: "lightning", amount: take });
        const invoice = invoiceSats(r.artifact.bolt11);
        try {
          const q = await senderClient.quote({ give: BTC, to: r.artifact.bolt11 });
          out.push({ invoice, give: q.give.amount, fee: q.fee.amount });
        } catch (e) {
          out.push({ invoice, quoteError: errText(e) });
        }
      } catch (e) {
        out.push({ take, receiveError: errText(e) });
      }
    }
    // An amount pinned beside an invoice, and a give-pinned quote with no invoice.
    for (const [label, input] of [
      ["invoice + amount", { give: BTC, to: invoices.get(AMOUNTS[0]), amount: BigInt(1) }],
      [
        "no invoice, give-exact",
        { give: BTC, take: btcOn("bolt11", network), amount: BigInt(5000), amountOn: "give" },
      ],
    ] as const) {
      try {
        const q = await senderClient.quote(input as never);
        out.push({ label, give: q.give.amount, take: q.take.amount, fee: q.fee.amount });
      } catch (e) {
        out.push({ label, error: errText(e) });
      }
    }
    return out;
  });

  // ---- d. accept without funds ----
  const payInvoice = invoices.get(PAY_AMOUNT) ?? [...invoices.values()][0];
  if (payInvoice && available === 0) {
    await step("d_accept_unfunded", async () => {
      const before = (await senderClient.swaps()).length;
      try {
        const swap = await senderClient.accept(
          await senderClient.quote({ give: BTC, to: payInvoice })
        );
        return { unexpected: swap.outcome };
      } catch (e) {
        return {
          error: errText(e),
          swapsBefore: before,
          swapsAfter: (await senderClient.swaps()).length,
        };
      }
    });
  }

  // ---- e. the real payment ----
  if (payInvoice && available > 0) {
    await step("e_pay", async () => {
      const quote = await senderClient.quote({ give: BTC, to: payInvoice });
      if (quote.give.amount > BigInt(available)) {
        return { skipped: `needs ${quote.give.amount}, the sender has ${available}` };
      }
      const t = Date.now();
      const swap = await senderClient.accept(quote);
      const acceptMs = Date.now() - t;
      const final = await waitFor(
        senderClient,
        swap.id,
        ["paid", "refunded", "failed", "needs_recovery"],
        WAIT_SECONDS
      );
      const paidMs = Date.now() - t;
      await sleep(5000);
      return {
        give: quote.give.amount,
        take: quote.take.amount,
        fee: quote.fee.amount,
        acceptMs,
        acceptOutcome: swap.outcome,
        fundingTxid: swap.fundingTxid,
        finalOutcome: final?.outcome,
        failure: final?.failure,
        paidMs,
        senderBefore: available,
        senderAfter: (await sender.getBalance()).available,
        senderSpent: available - (await sender.getBalance()).available,
        receiverAfter: (await receiver.getBalance()).available,
        receiverSwaps: (await receiverClient.swaps()).map((s) => `${s.take.amount}:${s.outcome}`),
      };
    });
  }

  // ---- f. a payment that cannot complete ----
  if (FAIL) {
    await step("f_stuck", async () => {
      const balance = (await sender.getBalance()).available;
      // A second receiver whose client is disposed right away: its hold invoice is never claimed.
      const deaf = await buildWallet(randomBytes(32).toString("hex"));
      const deafClient = createSwapClient({
        wallet: deaf,
        repository: new InMemoryAssetSwapRepository(),
      });
      const r = await deafClient.receive({ via: "lightning", amount: PAY_AMOUNT });
      await deafClient[Symbol.asyncDispose]();
      const quote = await senderClient.quote({ give: BTC, to: r.artifact.bolt11 });
      if (quote.give.amount > BigInt(balance)) {
        return { skipped: `needs ${quote.give.amount}, the sender has ${balance}` };
      }
      const swap = await senderClient.accept(quote);
      const final = await waitFor(
        senderClient,
        swap.id,
        ["paid", "refunded", "failed", "needs_recovery"],
        WAIT_SECONDS
      );
      return {
        give: quote.give.amount,
        swapId: swap.id,
        refundLocktimeInSec: swap.refundLocktime ? swap.refundLocktime - nowSec() : null,
        outcomeAfterWait: final?.outcome,
        failure: final?.failure,
        blockedReason: final?.blockedReason,
        senderBefore: balance,
        senderAfter: (await sender.getBalance()).available,
        note: "re-run after the refund locktime: the resumed client should refund it",
      };
    });
  }

  await step("z_final", async () => ({
    senderBalance: await sender.getBalance(),
    senderSwaps: (await senderClient.swaps()).map((s) => ({
      id: s.id,
      outcome: s.outcome,
      give: s.give.amount,
      refundLocktimeInSec: s.refundLocktime ? s.refundLocktime - nowSec() : null,
      failure: s.failure,
    })),
    storedBytes: (state.storage["ln:spike-out"] ?? "").length,
  }));
  summary.updates = updates;
  await senderClient[Symbol.asyncDispose]().catch(() => {});
  await receiverClient[Symbol.asyncDispose]().catch(() => {});
  await Promise.all([sender.dispose(), receiver.dispose()]).catch(() => {});
}

main()
  .catch((e) => {
    summary.fatal = errText(e);
    log(`FATAL ${errText(e)}`);
  })
  .finally(() => {
    summary.totalMs = Date.now() - T0;
    writeFileSync(OUT, safeJson(summary, 2));
    console.log(`\nresult written to ${OUT}\nstate (sender key, swap records) in ${STATE}`);
    process.exit(0);
  });
