import { afterEach, describe, expect, it, vi } from "vitest";
import { getOperatorInfo } from "./operator";

const SIGNER = "02" + "99".repeat(32);

// What arkd answers on GET /v1/info: int64 fields are JSON strings.
const info = {
  signerPubkey: SIGNER,
  unilateralExitDelay: "2048",
  dust: "330",
  network: "mutinynet",
  sessionDuration: "30",
};

function fetchReturning(body: unknown, init: { ok?: boolean; status?: number } = {}) {
  return vi.fn(async () => ({
    ok: init.ok ?? true,
    status: init.status ?? 200,
    json: async () => body,
  })) as unknown as typeof fetch;
}

describe("getOperatorInfo", () => {
  it("reads /v1/info and parses the numbers", async () => {
    const fetchMock = fetchReturning(info);
    const result = await getOperatorInfo({ url: "https://op.example/", fetch: fetchMock });
    expect(fetchMock).toHaveBeenCalledWith("https://op.example/v1/info", {
      signal: expect.any(AbortSignal),
    });
    expect(result).toEqual({
      signerPubkey: SIGNER,
      emulatorPubkey: SIGNER,
      dust: 330,
      exitDelay: 2048,
      network: "mutinynet",
    });
  });

  it("uses the signer key as the emulator key, as the SDK does by default", async () => {
    const result = await getOperatorInfo({ fetch: fetchReturning(info) });
    expect(result.emulatorPubkey).toBe(result.signerPubkey);
  });

  it("rejects a failed response", async () => {
    await expect(
      getOperatorInfo({ fetch: fetchReturning({}, { ok: false, status: 502 }) })
    ).rejects.toThrow(/502/);
  });

  it("rejects an answer it cannot trust", async () => {
    await expect(
      getOperatorInfo({ fetch: fetchReturning({ ...info, signerPubkey: "nope" }) })
    ).rejects.toThrow(/signerPubkey/);
    await expect(
      getOperatorInfo({ fetch: fetchReturning({ ...info, dust: "abc" }) })
    ).rejects.toThrow(/dust/);
    await expect(
      getOperatorInfo({ fetch: fetchReturning({ ...info, unilateralExitDelay: "0" }) })
    ).rejects.toThrow(/unilateralExitDelay/);
    await expect(
      getOperatorInfo({ fetch: fetchReturning({ ...info, network: "elsewhere" }) })
    ).rejects.toThrow(/network/);
  });
});

describe("getOperatorInfo on the server", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("reuses the answer and does not keep a failure", async () => {
    const down = vi.fn(async () => Promise.reject(new Error("down")));
    vi.stubGlobal("fetch", down);
    await expect(getOperatorInfo()).rejects.toThrow("down");

    const up = fetchReturning(info);
    vi.stubGlobal("fetch", up);
    await getOperatorInfo();
    await getOperatorInfo();
    expect(up).toHaveBeenCalledTimes(1);
  });
});
