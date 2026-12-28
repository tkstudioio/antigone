// The gateway's owner outside the pages: the key, and a session over HTTP. It imports no helper of the pages, as
// the setup uses it before any test.
import { randomBytes, randomUUID } from "node:crypto";
import { request, type APIResponse } from "@playwright/test";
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
import { APP_URL, newClientAddress } from "./ports";

export const ADMIN_USERNAME = "e2e-owner";

/** Derived from words, so that a browser can restore the account (`e2e/admin.ts`). */
export function newAdminKey() {
  return adminKeyOf(generateMnemonic(), randomBytes(12).toString("hex"));
}

export function adminKeyOf(words: string, passphrase: string) {
  const privateKey = mnemonicToPrivateKey(words, passphrase);
  return { words, passphrase, privateKey, pubkey: derivePubkey(privateKey) };
}

export type AdminKey = ReturnType<typeof adminKeyOf>;

type AdminCalls = {
  signed(method: "POST" | "PUT", path: string, payload: object): Promise<unknown>;
  read(path: string): Promise<unknown>;
};

/** Signs in as the admin over HTTP, as the pages do, and hands `work` the calls of that session. */
export async function asAdmin<T>(
  { privateKey, pubkey }: AdminKey,
  work: (calls: AdminCalls) => Promise<T>
) {
  // Keeps the cookies of the session from one call to the next.
  // Its own address: registering is limited to 5 a minute, and a run signs in here more than once.
  const http = await request.newContext({
    baseURL: APP_URL,
    extraHTTPHeaders: { "x-real-ip": newClientAddress() },
  });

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
    return await work({ signed, read: async (path) => json(await http.get(path)) });
  } finally {
    await http.dispose();
  }
}
