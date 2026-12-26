import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ACCOUNT = { username: "alice", pubkey: "02aa", privateKey: "11".repeat(32) };

function fakeStorage() {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
  };
}

describe("profile store", () => {
  let session: ReturnType<typeof fakeStorage>;
  let local: ReturnType<typeof fakeStorage>;

  beforeEach(() => {
    vi.resetModules();
    session = fakeStorage();
    local = fakeStorage();
    vi.stubGlobal("window", { sessionStorage: session, localStorage: local });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("keeps the unlocked key in memory only", async () => {
    const { default: store } = await import("./profile");
    store.getState().setAccount(ACCOUNT);
    expect(store.getState().account).toEqual(ACCOUNT);
    expect(session.map.size).toBe(0);
    expect(local.map.size).toBe(0);
  });

  it("forgets the key on clear", async () => {
    const { default: store } = await import("./profile");
    store.getState().setAccount(ACCOUNT);
    store.getState().clear();
    expect(store.getState().account).toBeUndefined();
  });

  it("deletes the key an earlier version left in sessionStorage, without unlocking with it", async () => {
    session.map.set("unlocked-account", JSON.stringify(ACCOUNT));
    const { default: store } = await import("./profile");
    expect(session.map.has("unlocked-account")).toBe(false);
    expect(store.getState().account).toBeUndefined();
  });

  it("loads when the browser refuses access to storage", async () => {
    vi.stubGlobal("window", {
      get sessionStorage() {
        throw new Error("SecurityError");
      },
    });
    await expect(import("./profile")).resolves.toBeDefined();
  });
});
