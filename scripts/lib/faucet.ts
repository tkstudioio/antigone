// The Mutinynet faucet (https://faucet.mutinynet.com) over HTTP: the calls of
// https://github.com/benthecarman/mutinynet-cli that our tests need. docs/testing.md#test-sats
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { parseEnv } from "node:util";

const FAUCET_URL = "https://faucet.mutinynet.com";
const TIMEOUT_MS = 45_000;

/** Where `pnpm faucet login` keeps the token on a developer's machine: ignored by git, not read by Next. */
export const CREDENTIAL_FILE = ".env.e2e.local";
const CREDENTIAL = "FAUCET_GITHUB_TOKEN";

export class FaucetError extends Error {
  /** `maybePaid`: the request may have gone through, so repeating it could pay twice. */
  constructor(
    message: string,
    readonly maybePaid = false
  ) {
    super(`Mutinynet faucet: ${message}`);
    this.name = "FaucetError";
  }
}

/** For an error's message: short, and with no invoice, which can still be paid. */
const excerpt = (text: string) => text.replace(/\bln(bc|tb)\w+/gi, "<invoice>").slice(0, 300);

/** `pays`: a request without an answer may have paid. */
async function call(url: string, init: RequestInit = {}, pays = false) {
  let response: Response;
  let text: string;
  try {
    response = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
    text = await response.text();
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new FaucetError(`${new URL(url).host} does not answer (${reason})`, pays);
  }
  let data: Record<string, unknown> = {};
  try {
    data = JSON.parse(text) as Record<string, unknown>;
  } catch {
    // not JSON: `text` says what went wrong
  }
  return { status: response.status, ok: response.ok, data, text: excerpt(text) };
}

const post = (
  url: string,
  body: object,
  headers: Record<string, string> = {},
  { pays = false } = {}
) =>
  call(
    url,
    {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json", ...headers },
      body: JSON.stringify(body),
    },
    pays
  );

/** The GitHub token, from the environment (CI) or from the file `pnpm faucet login` wrote. */
export function githubToken(file = CREDENTIAL_FILE): string {
  const stored = existsSync(file) ? parseEnv(readFileSync(file, "utf8"))[CREDENTIAL] : undefined;
  const token = process.env[CREDENTIAL] || stored;
  if (!token) throw new FaucetError(`no ${CREDENTIAL}: run \`pnpm faucet login\``);
  return token;
}

/** Whether a test can ask for sats (docs/testing.md#test-sats). */
export function hasFaucetToken() {
  try {
    return Boolean(githubToken());
  } catch {
    return false;
  }
}

/** Writes the token to `file`, keeping its other lines. */
export function saveGithubToken(token: string, file = CREDENTIAL_FILE) {
  const lines = existsSync(file) ? readFileSync(file, "utf8").split(/\r?\n/) : [];
  const others = lines.filter((line) => line && !line.startsWith(`${CREDENTIAL}=`));
  writeFileSync(file, [...others, `${CREDENTIAL}=${token}`, ""].join("\n"), { mode: 0o600 });
}

/**
 * GitHub's device flow for the faucet's own OAuth app: the faucet refuses any other GitHub token, a
 * personal access token included. `show` tells the person where to enter the code.
 */
export async function loginWithGithub(show: (url: string, code: string) => void): Promise<string> {
  const app = await call(`${FAUCET_URL}/auth/github/client_id`);
  const clientId = app.data.client_id;
  if (!app.ok || typeof clientId !== "string") {
    throw new FaucetError(`no GitHub login (HTTP ${app.status} ${app.text})`);
  }
  const { data: device, text } = await post("https://github.com/login/device/code", {
    client_id: clientId,
    scope: "user:email",
  });
  if (typeof device.device_code !== "string") {
    throw new FaucetError(`GitHub did not start the login (${text})`);
  }
  show(String(device.verification_uri), String(device.user_code));

  let interval = Number(device.interval) || 5;
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, interval * 1_000));
    const { data } = await post("https://github.com/login/oauth/access_token", {
      client_id: clientId,
      device_code: device.device_code,
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
    });
    if (typeof data.access_token === "string") return data.access_token;
    if (data.error === "slow_down") interval += 5;
    else if (data.error !== "authorization_pending") {
      throw new FaucetError(`GitHub refused the login (${String(data.error)})`);
    }
  }
}

/** The `Authorization` header of a session: the GitHub token is exchanged for a faucet one (24 h). */
async function authorization(token: string) {
  const { ok, status, data } = await post(`${FAUCET_URL}/auth/github/device`, { code: token });
  if (status === 401) {
    throw new FaucetError("it refused the GitHub token: run `pnpm faucet login` again");
  }
  if (status === 400) throw new FaucetError("this GitHub account is banned");
  if (!ok || typeof data.token !== "string") throw new FaucetError(`login failed (HTTP ${status})`);
  return { authorization: `Bearer ${data.token}` };
}

/** What is left of the rolling 24 hours, for this account and IP address together. */
export async function faucetLimits(token = githubToken()) {
  const { ok, status, data, text } = await call(`${FAUCET_URL}/api/limits`, {
    headers: await authorization(token),
  });
  if (!ok) throw new FaucetError(`HTTP ${status} ${text}`);
  return { remaining: Number(data.remaining_sats), daily: Number(data.max_daily_sats) };
}

/**
 * Asks the faucet to pay, once: never repeated here, since a request that failed half way may have paid
 * (`FaucetError.maybePaid`).
 */
async function requestPayment(path: string, body: object, token: string) {
  const headers = await authorization(token);
  const { ok, status, data, text } = await post(`${FAUCET_URL}${path}`, body, headers, {
    pays: true,
  });
  if (ok) return data;
  const reason = typeof data.error === "string" ? excerpt(data.error) : text;
  if (status === 429) throw new FaucetError(`daily limit reached. ${reason}`);
  throw new FaucetError(`HTTP ${status} ${reason}`, status >= 500);
}

/**
 * Sends `sats` to a Bitcoin address; returns the transaction id. Not `/api/arkade`, which pays Arkade
 * addresses: in December 2026 it answered "pending" and the sats never came.
 */
export async function requestSats(address: string, sats: number, token = githubToken()) {
  return String((await requestPayment("/api/onchain", { address, sats }, token)).txid);
}

/** Pays a Lightning invoice, whose amount counts towards the daily limit. */
export async function payInvoice(bolt11: string, token = githubToken()): Promise<void> {
  await requestPayment("/api/lightning", { bolt11 }, token);
}
