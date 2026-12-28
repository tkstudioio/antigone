// Without fee settings signed by the admin the gateway takes no payments. Saved over HTTP, as the admin
// page does it.
import { randomBytes, randomUUID } from "node:crypto";
import { request, type APIResponse } from "@playwright/test";
import { arkadeAddressForPubkey } from "@/lib/ark/address";
import { signMessage } from "@/lib/auth/signature";
import {
  AUDIENCE_HEADER,
  bodySha256Hex,
  canonicalSignedMessage,
  loginChallengeMessage,
  NONCE_HEADER,
  SIGNATURE_HEADER,
  TIMESTAMP_HEADER,
} from "@/lib/auth/signed-envelope";
import { derivePubkey, generateMnemonic, mnemonicToPrivateKey } from "@/lib/utils";
import { OPERATOR_INFO } from "./operator";
import { APP_URL } from "./ports";

export const FEE_BPS = 100;

export const ADMIN_USERNAME = "e2e-owner";

/** Derived from words, so that a browser can restore the account (`e2e/admin.ts`). */
export function newAdminKey() {
  const words = generateMnemonic();
  const passphrase = randomBytes(12).toString("hex");
  const privateKey = mnemonicToPrivateKey(words, passphrase);
  return { words, passphrase, privateKey, pubkey: derivePubkey(privateKey) };
}

export async function saveFeeSettings({ privateKey, pubkey }: ReturnType<typeof newAdminKey>) {
  // Keeps the cookies of the session from one call to the next.
  const http = await request.newContext({ baseURL: APP_URL });

  async function json(response: APIResponse) {
    if (!response.ok()) {
      throw new Error(`${response.url()}: HTTP ${response.status()} ${await response.text()}`);
    }
    return response.json();
  }
  async function signed(method: "POST" | "PUT", path: string, payload: object) {
    const body = Buffer.from(JSON.stringify(payload));
    const ts = Date.now();
    const nonce = randomUUID();
    const envelope = {
      audience: APP_URL,
      method,
      path,
      ts,
      nonce,
      bodySha256: bodySha256Hex(body),
    };
    return json(
      await http.fetch(path, {
        method,
        data: body,
        headers: {
          "content-type": "application/json",
          [SIGNATURE_HEADER]: signMessage(canonicalSignedMessage(envelope), privateKey),
          [TIMESTAMP_HEADER]: String(ts),
          [NONCE_HEADER]: nonce,
          [AUDIENCE_HEADER]: APP_URL,
        },
      })
    );
  }

  try {
    await signed("POST", "/api/auth/register", { pubkey, username: ADMIN_USERNAME });
    const { nonce } = await json(await http.post("/api/auth/challenge", { data: { pubkey } }));
    const signature = signMessage(loginChallengeMessage(APP_URL, nonce, pubkey), privateKey);
    const { csrfToken } = await json(await http.get("/api/auth/csrf"));
    await json(
      await http.post("/api/auth/callback/credentials", {
        form: { csrfToken, pubkey, nonce, signature, json: "true" },
      })
    );
    const feeAddress = arkadeAddressForPubkey(pubkey, {
      signerPubkey: OPERATOR_INFO.signerPubkey,
      unilateralExitDelay: BigInt(OPERATOR_INFO.unilateralExitDelay),
    });
    await signed("PUT", "/api/admin/settings", { feeBps: FEE_BPS, feeAddress });
  } finally {
    await http.dispose();
  }
}
