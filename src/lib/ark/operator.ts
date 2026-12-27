import { networks } from "@arkade-os/sdk";

import { OPERATOR_URL } from "@/lib/ark/operator-url";
import { memoize } from "@/lib/memoize";

export { OPERATOR_URL };

export type NetworkName = keyof typeof networks;

export type OperatorInfo = {
  /** 33-byte compressed hex. */
  signerPubkey: string;
  /**
   * The key the Arkade Script of new contracts is built on. The SDK takes the operator's own
   * signer key for it (`Arkade.emulatorKey` is `signerPubkey` unless `emulatorPubkey` is passed
   * to `Arkade.connect`, and it never reads the emulator's report), so this mirrors that.
   */
  emulatorPubkey: string;
  /** Dust limit, sats. */
  dust: number;
  /** Unilateral exit delay, seconds (blocks below 512). */
  exitDelay: number;
  network: NetworkName;
};

const KEY = /^0[23][0-9a-f]{64}$/;

/** An operator that does not answer within this is taken as down. */
export const OPERATOR_INFO_TIMEOUT_MS = 8_000;
/** How long the server reuses the info (dust, keys and delays change with operator upgrades). */
export const OPERATOR_INFO_TTL_MS = 60_000;

const serverInfo = memoize(() => fetchOperatorInfo({}), OPERATOR_INFO_TTL_MS);

function positiveInteger(value: unknown, name: string): number {
  const n = typeof value === "string" || typeof value === "number" ? Number(value) : NaN;
  if (value === "" || !Number.isSafeInteger(n) || n <= 0) {
    throw new Error(`operator info: bad ${name} ${JSON.stringify(value)}`);
  }
  return n;
}

/**
 * Calls the operator's `GET /v1/info`. The same function runs in the browser (straight to the
 * operator, so the buyer never relies on the gateway for these numbers) and on the server, which
 * reuses the answer for {@link OPERATOR_INFO_TTL_MS} (the browser has its own query cache).
 */
export function getOperatorInfo(
  options: { url?: string; fetch?: typeof fetch } = {}
): Promise<OperatorInfo> {
  const shared = typeof window === "undefined" && !options.url && !options.fetch;
  return shared ? serverInfo() : fetchOperatorInfo(options);
}

async function fetchOperatorInfo(options: {
  url?: string;
  fetch?: typeof fetch;
}): Promise<OperatorInfo> {
  const base = (options.url ?? OPERATOR_URL).replace(/\/+$/, "");
  const response = await (options.fetch ?? fetch)(`${base}/v1/info`, {
    signal: AbortSignal.timeout(OPERATOR_INFO_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`operator info: HTTP ${response.status}`);
  const body = (await response.json()) as Record<string, unknown>;

  const signerPubkey = body.signerPubkey;
  if (typeof signerPubkey !== "string" || !KEY.test(signerPubkey)) {
    throw new Error("operator info: bad signerPubkey");
  }
  const network = body.network;
  if (typeof network !== "string" || !Object.hasOwn(networks, network)) {
    throw new Error(`operator info: unsupported network ${JSON.stringify(network)}`);
  }
  return {
    signerPubkey,
    emulatorPubkey: signerPubkey,
    dust: positiveInteger(body.dust, "dust"),
    exitDelay: positiveInteger(body.unilateralExitDelay, "unilateralExitDelay"),
    network: network as NetworkName,
  };
}
