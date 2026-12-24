import { describe, expect, it } from "vitest";
import {
  appendSendLog,
  readSendLog,
  SEND_LOG_MAX_ENTRIES,
  sendLogKey,
  type SendLogEntry,
} from "./send-log";

function memory() {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
  };
}

const entry = (n: number, extra: Partial<SendLogEntry> = {}): SendLogEntry => ({
  txid: `tx${n}`,
  destination: "tark1abc",
  kind: "external",
  amount: 1000,
  createdAt: n,
  ...extra,
});

describe("send log", () => {
  it("keeps one log per account", () => {
    const storage = memory();
    appendSendLog(storage, "02aa", entry(1));
    appendSendLog(storage, "02bb", entry(2));
    expect(readSendLog(storage, "02aa").map((e) => e.txid)).toEqual(["tx1"]);
    expect(readSendLog(storage, "02bb").map((e) => e.txid)).toEqual(["tx2"]);
  });

  it("replaces a repeated entry of the same txid and direction, keeps in and out apart", () => {
    const storage = memory();
    appendSendLog(storage, "02aa", entry(1));
    appendSendLog(storage, "02aa", entry(1, { amount: 5 }));
    appendSendLog(storage, "02aa", entry(1, { direction: "in" }));
    const log = readSendLog(storage, "02aa");
    expect(log).toHaveLength(2);
    expect(log.find((e) => !e.direction)?.amount).toBe(5);
  });

  it("caps the log, dropping the oldest", () => {
    const storage = memory();
    for (let i = 0; i < SEND_LOG_MAX_ENTRIES + 3; i++) appendSendLog(storage, "02aa", entry(i));
    const log = readSendLog(storage, "02aa");
    expect(log).toHaveLength(SEND_LOG_MAX_ENTRIES);
    expect(log[0].txid).toBe("tx3");
  });

  it("treats garbage, bad entries and a missing store as empty", () => {
    const storage = memory();
    storage.setItem(sendLogKey("02aa"), "{not json");
    expect(readSendLog(storage, "02aa")).toEqual([]);
    storage.setItem(sendLogKey("02aa"), JSON.stringify([entry(1), { txid: 1 }, null]));
    expect(readSendLog(storage, "02aa")).toHaveLength(1);
    expect(readSendLog(undefined, "02aa")).toEqual([]);
    appendSendLog(storage, "02aa", entry(2, { kind: "lightning" }));
    expect(readSendLog(storage, "02aa").map((e) => e.kind)).toContain("lightning");
    expect(() => appendSendLog(undefined, "02aa", entry(1))).not.toThrow();
  });
});
