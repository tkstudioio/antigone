import { describe, expect, it } from "vitest";
import { SignedRequestError } from "@/lib/auth/signed-request";
import {
  expiryProgress,
  payPageStage,
  registerFailure,
  registerNote,
  showsRateWarning,
  type PayPageStage,
} from "@/lib/pay-page-stage";

const nowMs = 1_800_000_000_000;
const nowSec = nowMs / 1000;

const base: Parameters<typeof payPageStage>[0] = {
  viewError: null,
  depsError: false,
  loaded: true,
  status: "awaiting_payment",
  amount: 5000,
  paidAmount: null,
  coin: null,
  coinRead: "ok",
  everFunded: false,
  stranded: false,
  swapped: false,
  limited: null,
  linkPin: "ok",
  expiresAtMs: nowMs + 600_000,
  nowMs,
  hasContract: true,
  storageWritable: true,
  arbiterTrusted: true,
  registerStarted: false,
  registerFailed: false,
  key: { source: "local", ours: true },
  keyFromLink: false,
  hasLocalRecord: true,
  verification: { kind: "ok" },
  registeredAtSec: nowSec - 60,
  payWindowSec: 900,
  lightning: "none",
  rateOk: true,
};

const stage = (o: Partial<typeof base>) => payPageStage({ ...base, ...o });
const fresh = { status: "created", hasContract: false, key: null } as const;

describe("payPageStage", () => {
  it("404", () => {
    expect(stage({ viewError: "not-found" })).toEqual({ kind: "error", reason: "not-found" });
  });
  it("a link made for another order: nothing to register, nothing to pay, whatever the status", () => {
    expect(stage({ ...fresh, linkPin: "mismatch" })).toEqual({ kind: "altered" });
    expect(stage({ ...fresh, linkPin: "mismatch", registerStarted: true })).toEqual({
      kind: "altered",
    });
    for (const status of ["awaiting_payment", "paid", "expired"] as const) {
      expect(stage({ status, linkPin: "mismatch" })).toEqual({ kind: "altered" });
    }
  });
  it("the gateway refuses a changed record", () => {
    expect(stage({ viewError: "altered", loaded: false })).toEqual({ kind: "altered" });
  });
  it("without the pin nothing is started or paid; a receipt opened with its code still works", () => {
    expect(stage({ ...fresh, linkPin: "none" })).toEqual({ kind: "incomplete" });
    expect(stage({ ...fresh, linkPin: "none", registerStarted: true })).toEqual({
      kind: "incomplete",
    });
    expect(stage({ linkPin: "none" })).toEqual({ kind: "incomplete" });
    expect(stage({ status: "paid", linkPin: "none" })).toEqual({ kind: "manage" });
    expect(stage({ status: "disputed", linkPin: "none" })).toEqual({ kind: "manage" });
  });
  it("the limited view never leads to paying, whatever else is at hand", () => {
    const limited = { codeTried: false };
    expect(stage({ ...fresh, limited })).toEqual({ kind: "incomplete" });
    expect(stage({ limited })).toEqual({ kind: "locked", unpaid: true });
    for (const status of ["paid", "disputed", "refunded", "expired"] as const) {
      expect(stage({ limited, status })).toEqual({ kind: "locked", unpaid: false });
    }
    expect(stage({ limited: { codeTried: true }, status: "paid" })).toEqual({ kind: "wrong-key" });
    expect(stage({ limited, loaded: false }).kind).toBe("locked");
  });
  it("a receipt link opens a receipt but never asks for money: its sender may hold the code", () => {
    const link = { key: { source: "code", ours: true }, keyFromLink: true } as const;
    expect(stage({ ...link, hasLocalRecord: false })).toEqual({ kind: "locked", unpaid: true });
    expect(stage({ ...link, hasLocalRecord: false, keyFromLink: false }).kind).toBe("pay");
    for (const status of ["paid", "refunded", "disputed"] as const) {
      expect(stage({ ...link, hasLocalRecord: false, status })).toEqual({ kind: "manage" });
    }
  });
  it("deps down", () => {
    expect(stage({ depsError: true })).toEqual({ kind: "error", reason: "cannot-verify" });
  });
  it("not loaded", () => {
    expect(stage({ loaded: false })).toEqual({ kind: "loading" });
  });
  it("fresh payment waits for the click", () => {
    expect(stage(fresh)).toEqual({ kind: "start" });
  });
  it("after the click", () => {
    expect(stage({ ...fresh, registerStarted: true })).toEqual({ kind: "registering" });
  });
  it("link expired on the start screen", () => {
    expect(stage({ ...fresh, expiresAtMs: nowMs })).toEqual({ kind: "expired" });
  });
  it("fresh, private mode", () => {
    expect(stage({ ...fresh, storageWritable: false })).toEqual({ kind: "storage" });
  });
  it("fresh, failed: try again", () => {
    expect(stage({ ...fresh, registerStarted: true, registerFailed: "retry" })).toEqual({
      kind: "register-failed",
      final: false,
    });
  });
  it("fresh, refused (409): the link is dead", () => {
    expect(stage({ ...fresh, registerStarted: true, registerFailed: "final" })).toEqual({
      kind: "register-failed",
      final: true,
    });
  });
  it("fresh, past expiry", () => {
    expect(stage({ ...fresh, nowMs: base.expiresAtMs })).toEqual({ kind: "expired" });
  });
  it("fresh, non-finite expiry fails closed", () => {
    expect(stage({ ...fresh, expiresAtMs: NaN })).toEqual({ kind: "expired" });
  });
  it("pay, non-finite expiry fails closed", () => {
    expect(stage({ expiresAtMs: NaN })).toEqual({ kind: "expired" });
  });
  it("lost response, reload (RF2)", () => {
    expect(stage({})).toMatchObject({ kind: "pay" });
  });
  it("money put on-chain: neither wait, nor already paid, nor pay", () => {
    const gone = { stranded: true, everFunded: true };
    for (const status of ["awaiting_payment", "expired"] as const) {
      expect(stage({ ...gone, status })).toEqual({ kind: "stranded" });
      expect(stage({ ...gone, status, paidAmount: 5000 })).toEqual({ kind: "stranded" });
      expect(stage({ ...gone, status, paidAmount: 4990 })).toEqual({ kind: "stranded" });
    }
    expect(stage({ ...gone, status: "paid", paidAmount: 5000 })).toEqual({ kind: "manage" });
  });
  it("started elsewhere", () => {
    expect(stage({ key: null, hasLocalRecord: false })).toEqual({ kind: "locked", unpaid: true });
  });
  it("paid, no key (RF4)", () => {
    expect(stage({ status: "paid", paidAmount: 5000, key: null })).toEqual({
      kind: "locked",
      unpaid: false,
    });
  });
  it("typed wrong code", () => {
    expect(stage({ key: { source: "code", ours: false } })).toEqual({ kind: "wrong-key" });
  });
  it("arbiter changed", () => {
    expect(stage({ arbiterTrusted: false })).toEqual({ kind: "arbiter" });
  });
  it("verifying", () => {
    expect(stage({ verification: { kind: "pending" } })).toEqual({ kind: "verifying" });
  });
  it("mismatch", () => {
    expect(stage({ verification: { kind: "mismatch", mismatches: ["amount"] } })).toEqual({
      kind: "blocked",
      mismatches: ["amount"],
    });
  });
  it("no verdict", () => {
    expect(stage({ verification: { kind: "error" } })).toEqual({ kind: "unverifiable" });
  });
  it("pay", () => {
    expect(stage({})).toEqual({ kind: "pay", remainingMs: 600_000 });
  });
  it("countdown at 0 (RF3)", () => {
    expect(stage({ nowMs: base.expiresAtMs })).toEqual({ kind: "expired" });
  });
  it("underpaid", () => {
    expect(stage({ paidAmount: 4990 })).toEqual({ kind: "underpaid" });
  });
  it("a coin this browser found overrules a gateway that says unpaid: no QR", () => {
    for (const status of ["awaiting_payment", "expired"] as const) {
      expect(stage({ status, coin: { at: "open", value: 5000 } })).toEqual({ kind: "unconfirmed" });
      expect(stage({ status, coin: { at: "open", value: 4990 } })).toEqual({ kind: "underpaid" });
      expect(stage({ status, coin: { at: "disputed", value: 5000 } })).toEqual({ kind: "manage" });
    }
  });
  it("a coin only this browser sees is arriving at first, unconfirmed later", () => {
    const seen = (sinceMs: number) => stage({ coin: { at: "open", value: 5000, sinceMs } });
    expect(seen(nowMs - 1_000)).toEqual({ kind: "arriving" });
    expect(seen(nowMs - 5 * 60_000)).toEqual({ kind: "unconfirmed" });
    // The gateway saw it and does not count it: never "just a moment".
    expect(stage({ paidAmount: 5000, coin: { at: "open", value: 5000, sinceMs: nowMs } })).toEqual({
      kind: "unconfirmed",
    });
  });
  it("money that came and went suppresses the QR", () => {
    for (const status of ["awaiting_payment", "expired"] as const) {
      expect(stage({ status, everFunded: true })).toEqual({ kind: "already-paid" });
    }
  });
  it("no QR until the coins were read, nor when the last read failed", () => {
    expect(stage({ coinRead: "pending" })).toEqual({ kind: "verifying" });
    expect(stage({ coinRead: "failed" })).toEqual({ kind: "unverifiable" });
  });
  it("no QR long after registering, even for the browser that did", () => {
    // Pay window 900 s and 600 s of tolerance; the gateway keeps moving expiresAt.
    expect(stage({ registeredAtSec: nowSec - 1_500 })).toMatchObject({ kind: "pay" });
    expect(stage({ registeredAtSec: nowSec - 1_501 })).toEqual({ kind: "expired" });
    expect(stage({ registeredAtSec: null })).toEqual({ kind: "expired" });
    // A late coin is still found.
    expect(stage({ registeredAtSec: nowSec - 9_999, coin: { at: "open", value: 5000 } })).toEqual({
      kind: "unconfirmed",
    });
  });
  it("another contract than the one kept here blocks everything", () => {
    for (const status of ["created", "awaiting_payment", "paid", "expired"] as const) {
      expect(stage({ status, swapped: true })).toEqual({ kind: "swapped" });
      expect(stage({ ...fresh, status, swapped: true })).toEqual({ kind: "swapped" });
    }
  });
  it("underpaid after expiry", () => {
    expect(stage({ status: "expired", paidAmount: 4990 })).toEqual({ kind: "underpaid" });
  });
  it("the whole amount arrived but does not count as paid: not underpaid", () => {
    for (const status of ["awaiting_payment", "expired"] as const) {
      expect(stage({ status, paidAmount: 5000 })).toEqual({ kind: "unconfirmed" });
    }
  });
  it("typed code, stale claimAt", () => {
    expect(
      stage({
        key: { source: "code", ours: true },
        hasLocalRecord: false,
        registeredAtSec: nowSec - 7200,
      })
    ).toEqual({ kind: "pay-blocked" });
  });
  it("typed code, fresh claimAt", () => {
    expect(stage({ key: { source: "code", ours: true }, hasLocalRecord: false })).toMatchObject({
      kind: "pay",
    });
  });
  it("typed code, non-finite TTL", () => {
    expect(
      stage({
        key: { source: "code", ours: true },
        hasLocalRecord: false,
        payWindowSec: NaN,
      })
    ).toEqual({ kind: "pay-blocked" });
  });
  it("typed code, unknown claimAt", () => {
    expect(
      stage({ key: { source: "code", ours: true }, hasLocalRecord: false, registeredAtSec: null })
    ).toEqual({ kind: "pay-blocked" });
  });
  it("paid", () => {
    expect(stage({ status: "paid", paidAmount: 5000 })).toEqual({ kind: "manage" });
  });
  it("released", () => {
    expect(stage({ status: "released", paidAmount: 5000 })).toEqual({ kind: "manage" });
  });
  it("expired without a coin", () => {
    expect(stage({ status: "expired" })).toEqual({ kind: "expired" });
  });
  it.each(["active", "funds-waiting"] as const)("Lightning %s past the window", (lightning) => {
    expect(stage({ lightning, nowMs: base.expiresAtMs })).toEqual({ kind: "lightning-late" });
    expect(stage({ lightning, status: "expired" })).toEqual({ kind: "lightning-late" });
  });
  it("Lightning none past the window stays expired", () => {
    expect(stage({ lightning: "none", status: "expired" })).toEqual({ kind: "expired" });
  });
  it("never lightning-late without a verified contract", () => {
    const late = { lightning: "active", nowMs: base.expiresAtMs } as const;
    expect(stage({ ...late, verification: { kind: "pending" } })).toEqual({ kind: "verifying" });
    expect(stage({ ...late, ...fresh })).toEqual({ kind: "expired" });
  });
  it("Lightning within the window stays pay", () => {
    expect(stage({ lightning: "active" })).toMatchObject({ kind: "pay" });
  });
});

describe("expiryProgress", () => {
  it("shows half of the TTL left as 7:30", () => {
    expect(expiryProgress(nowMs + 450_000, 900, nowMs)).toEqual({ fraction: 0.5, label: "7:30" });
  });
  it("uses h:mm:ss from one hour", () => {
    expect(expiryProgress(nowMs + 3_723_000, 7200, nowMs).label).toBe("1:02:03");
  });
  it("is 0 and 0:00 once expired", () => {
    expect(expiryProgress(nowMs - 5_000, 900, nowMs)).toEqual({ fraction: 0, label: "0:00" });
    expect(expiryProgress(nowMs, 900, nowMs)).toEqual({ fraction: 0, label: "0:00" });
  });
  it("is 0 for a TTL that is not a positive finite number", () => {
    expect(expiryProgress(nowMs + 450_000, 0, nowMs).fraction).toBe(0);
    expect(expiryProgress(nowMs + 450_000, NaN, nowMs).fraction).toBe(0);
  });
  it("clamps to 1", () => {
    expect(expiryProgress(nowMs + 2_000_000, 900, nowMs).fraction).toBe(1);
  });
});

describe("registerFailure", () => {
  it("a refusal (409) or a link that expired on the server (410) is final", () => {
    expect(registerFailure(new SignedRequestError("x", 409))).toBe("final");
    expect(registerFailure(new SignedRequestError("x", 410))).toBe("final");
  });
  it("anything else can be retried", () => {
    expect(registerFailure(new SignedRequestError("x", 429))).toBe("retry");
    expect(registerFailure(new Error("network"))).toBe("retry");
  });
});

describe("payPageStage with a rate that does not verify", () => {
  const rateOk = false;
  const blocked = { kind: "blocked", mismatches: ["rate"] };
  const past = { expiresAtMs: nowMs - 1 };

  it("asks for no money, over Arkade or Lightning", () => {
    expect(stage({ rateOk })).toEqual(blocked);
    for (const lightning of ["active", "funds-waiting"] as const) {
      expect(stage({ rateOk, lightning, ...past })).toEqual(blocked);
      expect(stage({ rateOk, lightning, status: "expired" })).toEqual(blocked);
    }
    expect(stage({ rateOk, ...past })).toEqual({ kind: "expired" });
  });

  it("locks nobody out of money", () => {
    const open = { at: "open", value: 5000, sinceMs: nowMs } as const;
    for (const status of ["paid", "released", "disputed", "refunded", "resolved"] as const) {
      expect(stage({ rateOk, status })).toEqual({ kind: "manage" });
    }
    expect(stage({ rateOk, coin: { ...open, at: "disputed" } })).toEqual({ kind: "manage" });
    expect(stage({ rateOk, paidAmount: 4000 })).toEqual({ kind: "underpaid" });
    expect(stage({ rateOk, paidAmount: 5000 })).toEqual({ kind: "unconfirmed" });
    expect(stage({ rateOk, coin: open })).toEqual({ kind: "arriving" });
    expect(stage({ rateOk, everFunded: true })).toEqual({ kind: "already-paid" });
    expect(stage({ rateOk, stranded: true })).toEqual({ kind: "stranded" });
  });
});

describe("showsRateWarning", () => {
  const shown = (s: PayPageStage) => showsRateWarning(s, true);

  it("says why the ticket is in sats in every stage that has one", () => {
    const stages: PayPageStage[] = [
      { kind: "unverifiable" },
      { kind: "pay-blocked" },
      { kind: "locked", unpaid: true },
      { kind: "expired" },
      { kind: "already-paid" },
      { kind: "underpaid" },
      { kind: "arriving" },
      { kind: "blocked", mismatches: ["claimAt"] },
    ];
    for (const s of stages) expect(shown(s), s.kind).toBe(true);
    expect(showsRateWarning({ kind: "expired" }, false)).toBe(false);
  });

  it("is not beside a headline that names the rate, nor where there is no ticket", () => {
    expect(shown({ kind: "blocked", mismatches: ["rate"] })).toBe(false);
    // The receipt is its own ticket, with its own warning.
    expect(shown({ kind: "manage" })).toBe(false);
    expect(shown({ kind: "loading" })).toBe(false);
    expect(shown({ kind: "altered" })).toBe(false);
    expect(shown({ kind: "error", reason: "unreachable" })).toBe(false);
  });
});

describe("registerNote", () => {
  const failure = (message: string, status: number) =>
    Object.assign(new Error(message), { status });

  it("says the rate is unavailable, and stays retryable", () => {
    const error = failure(
      "The exchange rate is not available right now. Try again in a moment.",
      503
    );
    expect(registerNote(error)).toBe("The exchange rate is not available right now.");
    expect(registerFailure(error)).toBe("retry");
  });
  it("shows the server's sentence for a price that today's rate cannot pay", () => {
    const sentence =
      "At the current exchange rate this amount cannot be paid in bitcoin. Ask the merchant for a new payment link.";
    expect(registerNote(failure(sentence, 409))).toBe(sentence);
  });
  it("adds nothing to any other failure", () => {
    expect(registerNote(failure("The gateway cannot take payments right now", 503))).toBeNull();
    expect(registerNote(failure("Already registered", 409))).toBeNull();
    expect(registerNote("boom")).toBeNull();
  });
});
