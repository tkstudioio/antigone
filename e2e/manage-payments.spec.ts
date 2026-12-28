import type { Page } from "@playwright/test";
import { createMerchant, unlock } from "./account";
import { createApiKey, createPaymentByApi } from "./api";
import { createItemsPayment, createPaymentLink, expectItems, paymentIdOf, price } from "./payment";
import { expect, test } from "./test";

test.use({ operatorOffline: true });

test("sells a list of items", async ({ page, customerPage }) => {
  await createMerchant(page);
  const items = [
    { name: "Coffee", quantity: 2, price: 500 },
    { name: "Croissant", quantity: 1, price: 1_000 },
  ];
  const link = await createItemsPayment(page, items);

  await customerPage.goto(link);
  await expect(customerPage.getByRole("button", { name: `Pay ${price(2_000)}` })).toBeVisible();
  await expectItems(customerPage, items);
});

test("a cancelled link cannot be paid", async ({ page, customerPage }) => {
  await createMerchant(page);
  const link = await createPaymentLink(page, { sats: 2_000, reason: "Table for two" });

  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Cancel link" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Cancel link" }).click();
  await expect(dialog.getByText("Link cancelled")).toBeVisible();

  await customerPage.goto(link);
  await expect(customerPage.getByText("This payment link has expired")).toBeVisible();
  await expect(customerPage.getByRole("button", { name: `Pay ${price(2_000)}` })).toBeHidden();

  await dialog.getByRole("button", { name: "Done" }).click();
  await page.getByRole("link", { name: "Table for two" }).click();
  await expect(page).toHaveURL(`/payments/${paymentIdOf(link)}`);
  // The hero and the progress both say it.
  await expect(page.getByText("Link cancelled")).toHaveCount(2);
});

const table = (page: Page) => page.getByRole("table", { name: "Payments" });
/** The references of the rows on screen, in order. */
const references = (page: Page) => table(page).getByText(/^order-\d+$/);
/** `order-{from}` down to `order-{to}`: the list is newest first. */
const orders = (from: number, to: number) =>
  Array.from({ length: from - to + 1 }, (_, i) => `order-${from - i}`);

test("finds a payment among many", async ({ page }) => {
  const business = await createMerchant(page);
  const secret = await createApiKey(page, "Shop server");
  const ids = new Map<string, string>();
  // One at a time: the list orders them by creation.
  for (const reference of orders(21, 1).reverse()) {
    const created = await createPaymentByApi(secret, {
      amount: 2_000,
      reference,
      description: `Table of ${reference}`,
    });
    expect(created.status).toBe(201);
    ids.set(reference, created.data.id);
  }

  await page.getByRole("link", { name: "Payments", exact: true }).first().click();
  await expect(references(page)).toHaveText(orders(21, 2));
  await expect(page.getByText("Page 1 of 2 · 21 payments")).toBeVisible();
  await page.getByRole("button", { name: "Next" }).click();
  await expect(references(page)).toHaveText(["order-1"]);
  await expect(page.getByText("Page 2 of 2 · 21 payments")).toBeVisible();

  // A search starts again from the first page.
  const search = page.getByLabel("Search payments");
  await search.fill("order-7");
  await expect(references(page)).toHaveText(["order-7"]);
  await search.fill(ids.get("order-12")!.slice(8, 24));
  await expect(references(page)).toHaveText(["order-12"]);

  await table(page)
    .getByRole("link", { name: /order-12/ })
    .click();
  await page.getByRole("button", { name: "Cancel link" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Cancel link" }).click();
  await expect(page.getByText("Link cancelled")).toHaveCount(2);

  await page.getByRole("link", { name: "Payments", exact: true }).first().click();
  await page.getByRole("combobox", { name: "Status" }).click();
  await page.getByRole("option", { name: "Expired" }).click();
  await expect(references(page)).toHaveText(["order-12"]);

  await page.goto("/dashboard?page=9");
  await unlock(page, business);
  await expect(page.getByText("No payments on page 9")).toBeVisible();
  await page.getByRole("button", { name: "Go to page 1" }).click();
  await expect(references(page)).toHaveText(orders(21, 2));
});
