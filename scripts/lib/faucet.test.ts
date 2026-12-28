import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { faucetLimits, githubToken, payInvoice, requestSats, saveGithubToken } from "./faucet";

const fetchMock = vi.fn<typeof fetch>();
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
const session = () => fetchMock.mockResolvedValueOnce(json({ token: "jwt" }));

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "faucet-"));
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("FAUCET_GITHUB_TOKEN", "");
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  fetchMock.mockReset();
});

describe("requestSats", () => {
  it("exchanges the GitHub token, then pays the address with the faucet's", async () => {
    session().mockResolvedValueOnce(json({ txid: "ab" }));
    expect(await requestSats("tb1x", 2_000, "gho_x")).toBe("ab");
    const [exchange, send] = fetchMock.mock.calls;
    expect(exchange[0]).toBe("https://faucet.mutinynet.com/auth/github/device");
    expect(exchange[1]?.body).toBe('{"code":"gho_x"}');
    expect(send[0]).toBe("https://faucet.mutinynet.com/api/onchain");
    expect(send[1]?.body).toBe('{"address":"tb1x","sats":2000}');
    expect(send[1]?.headers).toMatchObject({ authorization: "Bearer jwt" });
  });

  it("says to log in again when the GitHub token is refused", async () => {
    fetchMock.mockResolvedValueOnce(new Response("", { status: 401 }));
    await expect(requestSats("tb1x", 1, "old")).rejects.toThrow(/pnpm faucet login/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("reports the daily limit as not paid", async () => {
    session().mockResolvedValueOnce(json({ error: "you have 5 left" }, 429));
    await expect(requestSats("tb1x", 9, "t")).rejects.toMatchObject({
      message: "Mutinynet faucet: daily limit reached. you have 5 left",
      maybePaid: false,
    });
  });

  it.each([
    ["a server error", () => fetchMock.mockResolvedValueOnce(json({ error: "down" }, 500))],
    ["a timeout", () => fetchMock.mockRejectedValueOnce(new Error("timed out"))],
  ])("does not send twice after %s, which may have paid", async (_, answer) => {
    session();
    answer();
    await expect(requestSats("tb1x", 9, "t")).rejects.toMatchObject({ maybePaid: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("knows that nothing was paid when the login does not answer", async () => {
    fetchMock.mockRejectedValueOnce(new Error("timed out"));
    await expect(requestSats("tb1x", 9, "t")).rejects.toMatchObject({
      message: "Mutinynet faucet: faucet.mutinynet.com does not answer (timed out)",
      maybePaid: false,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("payInvoice", () => {
  it("pays the invoice with the faucet's own token", async () => {
    session().mockResolvedValueOnce(json({ payment_hash: "ab" }));
    await payInvoice("lntbs1x", "gho_x");
    const [, send] = fetchMock.mock.calls;
    expect(send[0]).toBe("https://faucet.mutinynet.com/api/lightning");
    expect(send[1]?.body).toBe('{"bolt11":"lntbs1x"}');
    expect(send[1]?.headers).toMatchObject({ authorization: "Bearer jwt" });
  });

  it("does not pay twice after a server error, which may have paid", async () => {
    session().mockResolvedValueOnce(json({ error: "no route" }, 500));
    await expect(payInvoice("lntbs1x", "t")).rejects.toMatchObject({
      message: "Mutinynet faucet: HTTP 500 no route",
      maybePaid: true,
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["in JSON", (reason: string) => json({ error: reason }, 500)],
    ["as text", (reason: string) => new Response(reason, { status: 500 })],
  ])("keeps the invoice and a long text %s out of the error", async (_, answer) => {
    const bolt11 = `lntbs10u1${"x".repeat(400)}`;
    session().mockResolvedValueOnce(answer(`cannot pay ${bolt11}: ${"z".repeat(400)}`));
    const error = await payInvoice(bolt11, "t").catch((reason: Error) => reason);
    expect(error).toMatchObject({
      message: expect.stringMatching(/^Mutinynet faucet: HTTP 500 cannot pay <invoice>: z+$/),
    });
    expect((error as Error).message.length).toBeLessThan(350);
  });

  it("reports the daily limit as not paid", async () => {
    session().mockResolvedValueOnce(json({ error: "you have 5 left" }, 429));
    await expect(payInvoice("lntbs1x", "t")).rejects.toMatchObject({
      message: "Mutinynet faucet: daily limit reached. you have 5 left",
      maybePaid: false,
    });
  });
});

it("reads what is left of the day", async () => {
  session().mockResolvedValueOnce(json({ remaining_sats: 980_000, max_daily_sats: 1_000_000 }));
  expect(await faucetLimits("t")).toEqual({ remaining: 980_000, daily: 1_000_000 });
});

describe("the stored token", () => {
  it("replaces the old one and keeps the file's other lines", () => {
    const file = join(dir, "env");
    writeFileSync(file, "OTHER=1\nFAUCET_GITHUB_TOKEN=old\n");
    saveGithubToken("new", file);
    expect(readFileSync(file, "utf8")).toBe("OTHER=1\nFAUCET_GITHUB_TOKEN=new\n");
    expect(githubToken(file)).toBe("new");
  });

  it("gives way to the environment, and says how to log in when there is none", () => {
    const file = join(dir, "env");
    expect(() => githubToken(file)).toThrow(/pnpm faucet login/);
    saveGithubToken("file", file);
    vi.stubEnv("FAUCET_GITHUB_TOKEN", "ci");
    expect(githubToken(file)).toBe("ci");
  });
});
