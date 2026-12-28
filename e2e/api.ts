// The gateway as a merchant's server and the scheduler call it.
import type { Page } from "@playwright/test";
import { step } from "./account";
import { APP_URL, runValue } from "./ports";
import { expect } from "./test";

/**
 * A new API key, through the pages: from any page of a signed-in merchant whose key is unlocked. Ends
 * on `/api-keys`, with the dialog that shows the key still open.
 */
export async function openNewKey(page: Page, name: string) {
  // By the menu: loading the address would lock the key.
  await page.getByRole("link", { name: "API keys" }).click();
  await expect(step(page, "API keys")).toBeVisible();
  // With no key yet, the empty list has the same button under the header's.
  await page.getByRole("button", { name: "Create key" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name").fill(name);
  await dialog.getByRole("button", { name: "Create key" }).click();
  const secret = await dialog.getByLabel("API key", { exact: true }).inputValue();
  if (!secret.startsWith("sk_")) throw new Error("The dialog shows no API key");
  return { dialog, secret };
}

/** `openNewKey`, then the dialog closed; returns the key. */
export async function createApiKey(page: Page, name: string) {
  const { dialog, secret } = await openNewKey(page, name);
  // Not copied (no clipboard here), so closing asks first.
  await dialog.getByRole("button", { name: "Done" }).click();
  await page.getByRole("button", { name: "Close anyway" }).click();
  await expect(dialog).toBeHidden();
  return secret;
}

/** `POST /api/v1/payments` with the key `secret`; `headers` for e.g. `Idempotency-Key`. */
export async function createPaymentByApi(
  secret: string,
  body: {
    amount: number;
    reference?: string;
    description?: string;
    items?: { name: string; unitPrice: number; quantity: number }[];
  },
  headers?: Record<string, string>
) {
  const response = await fetch(`${APP_URL}/api/v1/payments`, {
    method: "POST",
    headers: {
      ...headers,
      authorization: `Bearer ${secret}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      successUrl: "https://shop.example/thanks",
      cancelUrl: "https://shop.example/cart",
      ...body,
    }),
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- a payment or an error: tests assert it
  const data: any = await response.json().catch(() => {
    throw new Error(`POST /api/v1/payments answered ${response.status} without JSON`);
  });
  return { status: response.status, data };
}

/** What the schedule does every 15 minutes (docs/lifecycle.md#the-tick). */
export async function runTick() {
  const response = await fetch(`${APP_URL}/api/internal/tick`, {
    headers: { authorization: `Bearer ${runValue("E2E_CRON_SECRET")}` },
  });
  expect(response.status, "the tick's status").toBe(200);
}
