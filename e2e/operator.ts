import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { request as httpsRequest } from "node:https";
import { arkadeAddressForPubkey } from "@/lib/ark/address";
import { derivePubkey, generateMnemonic, mnemonicToPrivateKey } from "@/lib/utils";
import { OPERATOR_PORT } from "./ports";

const MUTINYNET = "https://mutinynet.arkade.sh";

/**
 * What mutinynet's operator answered in December 2026 (public values): used when it cannot be reached
 * as the run starts, which only stops the tests that pay.
 */
export const OPERATOR_INFO = {
  version: "",
  signerPubkey: "03301078808e4f7bc0dadfe29e34b1df8eaf0108ef06b1722274075ebc107a127a",
  forfeitPubkey: "02dfcaec558c7e78cf3e38b898ba8a43cfb5727266bae32c5c5b3aeb32c558aa0b",
  forfeitAddress: "tb1qz5zgustrxzztljhfr5pm8s4m0a4v0pzqzct90v",
  checkpointTapscript:
    "03080040b27520dfcaec558c7e78cf3e38b898ba8a43cfb5727266bae32c5c5b3aeb32c558aa0bac",
  network: "mutinynet",
  sessionDuration: "60",
  unilateralExitDelay: "2048",
  boardingExitDelay: "604672",
  utxoMinAmount: "330",
  utxoMaxAmount: "-1",
  vtxoMinAmount: "1",
  vtxoMaxAmount: "-1",
  dust: "330",
  fees: {
    intentFee: {
      offchainInput: "0.0",
      offchainOutput: "0.0",
      onchainInput: "0.0",
      onchainOutput: "0.0",
    },
    txFeeRate: "0",
  },
  scheduledSession: null,
  deprecatedSigners: [],
  serviceStatus: {},
  digest: "3fb8d82dcace3ea00f19ff1a1b07fa752e0e845e01981855daa25f0c08b5e7ee",
  maxTxWeight: "40000",
  maxOpReturnOutputs: "3",
};

/** The Arkade address of a key on this operator. */
export const arkadeAddressOf = (pubkey: string) =>
  arkadeAddressForPubkey(pubkey, {
    signerPubkey: OPERATOR_INFO.signerPubkey,
    unilateralExitDelay: BigInt(OPERATOR_INFO.unilateralExitDelay),
  });

/** A valid key of nobody. */
export const newPubkey = () => derivePubkey(mnemonicToPrivateKey(generateMnemonic(), ""));

/** A valid address of nobody's wallet. */
export const newArkadeAddress = () => arkadeAddressOf(newPubkey());

/** Passes a request on to mutinynet and its answer back as it comes (event streams never end). */
function forward(request: IncomingMessage, response: ServerResponse) {
  const headers = { ...request.headers };
  delete headers.host;
  delete headers.connection;
  const upstream = httpsRequest(
    new URL(request.url ?? "/", MUTINYNET),
    { method: request.method, headers },
    (answer) => {
      response.writeHead(answer.statusCode ?? 502, answer.headers);
      response.flushHeaders();
      answer.on("error", () => response.destroy());
      answer.pipe(response);
    }
  );
  upstream.on("error", () => response.destroy());
  response.on("close", () => upstream.destroy());
  request.pipe(upstream);
}

/**
 * Stands between the app (its server and the browsers) and mutinynet's operator. `GET /v1/info`, enough
 * to derive addresses and compute fees, is read once and answered from here, so most tests need no
 * network; everything else goes to mutinynet. Which browsers may ask for more is up to `test.ts`.
 */
export async function startOperator() {
  const info = await fetch(`${MUTINYNET}/v1/info`, { signal: AbortSignal.timeout(5_000) })
    .then((answer) => (answer.ok ? answer.text() : null))
    .catch(() => null);
  const server = createServer((request, response) => {
    if (request.url !== "/v1/info") return forward(request, response);
    response.writeHead(200, {
      "content-type": "application/json",
      "access-control-allow-origin": "*",
      "access-control-allow-headers": "*",
    });
    response.end(request.method === "GET" ? (info ?? JSON.stringify(OPERATOR_INFO)) : undefined);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(OPERATOR_PORT, resolve);
  });
  return {
    stop: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
