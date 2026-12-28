import type { Page } from "@playwright/test";
import { createMerchant, step, unlock } from "./account";
import { createApiKey, createPaymentByApi } from "./api";
import { price } from "./payment";
import { expect, test } from "./test";

test.use({ operatorOffline: true });

const NAME = "Shop server";
const ORDER = { amount: 2_000, reference: "order-42", description: "Two coffees to go" };

const keyRow = (page: Page) =>
  page.getByRole("table", { name: "API keys" }).getByRole("row", { name: new RegExp(NAME) });

test("a key is shown once, and closing without copying asks first", async ({ page }) => {
  const business = await createMerchant(page);
  await page.getByRole("link", { name: "API keys" }).click();
  await expect(step(page, "API keys")).toBeVisible();
  // With no key yet, the empty list has the same button under the header's.
  await page.getByRole("button", { name: "Create key" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name").fill(NAME);
  await dialog.getByRole("button", { name: "Create key" }).click();
  await expect(dialog.getByRole("heading", { name: "Copy your key now" })).toBeVisible();
  const secret = await dialog.getByLabel("API key", { exact: true }).inputValue();
  // Compared here, so a failure does not print the key.
  expect(/^sk_[\w-]{43}$/.test(secret), "the shape of the key").toBe(true);

  await dialog.getByRole("button", { name: "Done" }).click();
  const confirm = page.getByRole("alertdialog", { name: "Close without copying the key?" });
  await expect(confirm).toBeVisible();
  await confirm.getByRole("button", { name: "Close anyway" }).click();
  await expect(dialog).toBeHidden();

  await expect(keyRow(page).getByRole("cell", { name: "Active", exact: true })).toBeVisible();

  await page.reload();
  await unlock(page, business);
  await expect(keyRow(page)).toBeVisible();
  expect((await page.content()).includes(secret), "the key is still on the page").toBe(false);
});

test("a server takes payments with the key until it is revoked", async ({ page, customerPage }) => {
  await createMerchant(page);
  const secret = await createApiKey(page, NAME);
  const idempotency = { "Idempotency-Key": "order-42" };

  const created = await createPaymentByApi(secret, ORDER, idempotency);
  expect(created.status).toBe(201);
  await customerPage.goto(created.data.checkoutUrl);
  await expect(customerPage.getByText(ORDER.description)).toBeVisible();
  // The button is there only for the order the link was made for.
  await expect(
    customerPage.getByRole("button", { name: `Pay ${price(ORDER.amount)}` })
  ).toBeVisible();

  const replayed = await createPaymentByApi(secret, ORDER, idempotency);
  expect(replayed.status).toBe(200);
  expect(replayed.data.id).toBe(created.data.id);
  const changed = await createPaymentByApi(secret, { ...ORDER, amount: 3_000 }, idempotency);
  expect(changed.status).toBe(422);

  await page.getByRole("button", { name: `Revoke ${NAME}` }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Revoke key" }).click();
  await expect(keyRow(page).getByRole("cell", { name: "Revoked", exact: true })).toBeVisible();

  const refused = await createPaymentByApi(secret, ORDER, idempotency);
  expect(refused.status).toBe(401);
});

async function expectItems(page: Page) {
  const line = (name: string) => page.getByRole("listitem").filter({ hasText: name });
  await expect(line("Coffee")).toContainText("2 × 500 sats");
  await expect(line("Coffee")).toContainText("1,000 sats");
  await expect(line("Croissant")).toContainText("1,000 sats");
}

test("a payment by API carries its items", async ({ page, customerPage }) => {
  await createMerchant(page);
  const secret = await createApiKey(page, NAME);
  const coffee = { name: "Coffee", unitPrice: 500, quantity: 2 };
  const croissant = { name: "Croissant", unitPrice: 1_000, quantity: 1 };

  const created = await createPaymentByApi(secret, { amount: 2_000, items: [coffee, croissant] });
  expect(created.status).toBe(201);

  await customerPage.goto(created.data.checkoutUrl);
  await expectItems(customerPage);

  await page.getByRole("link", { name: "Payments", exact: true }).first().click();
  // With no description of its own, the payment is named after its items.
  await page.getByRole("link", { name: "2× Coffee, Croissant" }).click();
  await expect(page).toHaveURL(`/payments/${created.data.id}`);
  await expectItems(page);

  const short = await createPaymentByApi(secret, {
    amount: 2_000,
    items: [coffee, { ...croissant, unitPrice: 999 }],
  });
  expect(short.status).toBe(422);
  expect(short.data.issues).toEqual([
    { path: "amount", message: "Must equal the total of the items" },
  ]);
});
