import { createHmac } from "node:crypto";
import type { Page } from "@playwright/test";
import { createMerchant, step, unlock } from "./account";
import { runTick } from "./api";
import { sql } from "./database";
import { createPaymentLink, paymentIdOf } from "./payment";
import { expect, test as base } from "./test";
import { startReceiver } from "./webhook-receiver";

const test = base.extend<{ receiver: Awaited<ReturnType<typeof startReceiver>> }>({
  receiver: async ({}, provide) => {
    const receiver = await startReceiver();
    await provide(receiver);
    await receiver.stop();
  },
});

test.use({ operatorOffline: true });

/** By the menu: loading the address would lock the key. */
async function openFromMenu(page: Page, title: "Payments" | "Webhooks") {
  await page.getByRole("link", { name: title, exact: true }).first().click();
  await expect(step(page, title)).toBeVisible();
}

async function saveUrl(page: Page, url: string) {
  await page.getByLabel("URL", { exact: true }).fill(url);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  // The badge follows what the server answered.
  await expect(page.getByText(url ? "On" : "Off", { exact: true })).toBeVisible();
}

/** Compare what this returns as a boolean: a failed assertion must not print the secret. */
async function revealSecret(page: Page) {
  await page.getByRole("button", { name: "Reveal secret" }).click();
  await expect(page.getByRole("button", { name: "Hide secret" })).toBeVisible();
  return page.getByLabel("Signing secret", { exact: true }).inputValue();
}

/** A link cancelled before anybody opened it: the tick sends its `payment.expired`. */
async function expireAPayment(page: Page) {
  await openFromMenu(page, "Payments");
  const link = await createPaymentLink(page, { sats: 25_000, reason: "Haircut and beard" });
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Cancel link" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Cancel link" }).click();
  await expect(dialog.getByText("Link cancelled")).toBeVisible();
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(dialog).toBeHidden();
  await runTick();
  return paymentIdOf(link);
}

/**
 * The delivery of a payment's event, as the Webhooks page shows it. The page does not poll, and the
 * tick of another test may still be recording the attempt: load it again until it shows.
 */
async function expectDelivery(page: Page, business: string, paymentId: string, shown: string[]) {
  const row = page
    .getByRole("table", { name: "Webhook deliveries" })
    .getByRole("row", { name: new RegExp(paymentId) });
  await expect(async () => {
    await page.reload();
    await unlock(page, business);
    for (const text of ["payment.expired", ...shown]) {
      await expect(row).toContainText(text, { timeout: 5_000 });
    }
  }).toPass({ timeout: 45_000 });
}

test("an event reaches the merchant's server, signed", async ({ page, receiver }) => {
  const business = await createMerchant(page);
  await openFromMenu(page, "Webhooks");
  await expect(page.getByText("Off", { exact: true })).toBeVisible();
  await saveUrl(page, receiver.url);
  const secret = await revealSecret(page);
  expect(/^whsec_[\w-]{43}$/.test(secret), "the shape of the secret").toBe(true);

  const paymentId = await expireAPayment(page);
  await expect.poll(() => receiver.calls.length).toBe(1);
  const [{ body, signature }] = receiver.calls;
  const [, t, v1] = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(signature) ?? [];
  expect(v1).toBe(createHmac("sha256", secret).update(`${t}.${body}`).digest("hex"));
  expect(JSON.parse(body)).toMatchObject({ type: "payment.expired", data: { paymentId } });

  await openFromMenu(page, "Webhooks");
  await expectDelivery(page, business, paymentId, ["Delivered"]);
});

test("a failed event is sent again", async ({ page, receiver }) => {
  const business = await createMerchant(page);
  await openFromMenu(page, "Webhooks");
  await saveUrl(page, receiver.url);
  receiver.answer(500);

  const paymentId = await expireAPayment(page);
  await expect.poll(() => receiver.calls.length).toBe(1);
  await openFromMenu(page, "Webhooks");
  // Not delivered: still waiting for its next attempt.
  await expectDelivery(page, business, paymentId, ["Pending", "HTTP 500", "1 attempt"]);

  receiver.answer(200);
  // Due now instead of in a minute. In whole seconds: the delivery claims the event by this value, which
  // it reads to the millisecond.
  await sql(
    "UPDATE webhook_event SET next_attempt_at = date_trunc('second', now() AT TIME ZONE 'utc') WHERE payment_id = $1",
    [paymentId]
  );
  await runTick();
  await expect.poll(() => receiver.calls.length).toBe(2);
  expect(receiver.calls[1].body).toBe(receiver.calls[0].body);
  await expectDelivery(page, business, paymentId, ["Delivered", "HTTP 200", "2 attempts"]);
});

test("rotating the secret replaces it, and an empty URL turns webhooks off", async ({ page }) => {
  await createMerchant(page);
  await openFromMenu(page, "Webhooks");
  await saveUrl(page, "https://shop.example/hooks/antigone");
  const first = await revealSecret(page);

  await page.getByRole("button", { name: "Rotate", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Rotate secret" }).click();
  // Hidden again once the new one is in place.
  const second = await revealSecret(page);
  expect(second.startsWith("whsec_"), "a new secret").toBe(true);
  expect(second === first, "the secret is the old one").toBe(false);

  await saveUrl(page, "");
});
