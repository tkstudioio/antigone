import type { Page } from "@playwright/test";
import { createMerchant, step, unlock } from "./account";
import { newArkadeAddress } from "./operator";
import { createPaymentLink, paymentIdOf } from "./payment";
import { expect, test } from "./test";

test.use({ operatorOffline: true });

/** By the menu: loading the address would lock the key. */
async function openFromMenu(page: Page, title: "Payments" | "Settings") {
  await page.getByRole("link", { name: title, exact: true }).first().click();
  await expect(step(page, title)).toBeVisible();
}

async function useAnotherAddress(page: Page, address: string) {
  await page.getByRole("radio", { name: /Another Arkade address/ }).check();
  await page.getByLabel("Arkade address", { exact: true }).fill(address);
}

async function save(page: Page) {
  await page.getByRole("button", { name: "Save changes" }).click();
}

/** The link shows once every change is saved. */
async function expectSaved(page: Page) {
  await expect(page.getByRole("link", { name: "Back to payments" })).toBeVisible();
  // The toast and the note under the form.
  await expect(page.getByText("Settings saved").first()).toBeVisible();
}

test("a new payout address is saved, signed, and stays", async ({ page }) => {
  const business = await createMerchant(page);
  await openFromMenu(page, "Settings");
  const address = newArkadeAddress();
  await useAnotherAddress(page, address);
  await save(page);
  await expectSaved(page);

  const stored = await (await page.request.get("/api/merchant/settings")).json();
  expect(stored.merchant.payoutAddress).toBe(address);

  await page.reload();
  await unlock(page, business);
  // The form shows only what this browser verified against its own signature.
  await expect(page.getByLabel("Arkade address", { exact: true })).toHaveValue(address);
  await expect(page.getByRole("button", { name: "Save changes" })).toBeDisabled();
});

test("an address that is not Arkade is refused", async ({ page }) => {
  await createMerchant(page);
  await openFromMenu(page, "Settings");
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "PUT") writes.push(request.url());
  });

  await useAnotherAddress(page, "tb1qz5zgustrxzztljhfr5pm8s4m0a4v0pzqzct90v");
  await save(page);
  await expect(page.getByText("Enter a valid Arkade address for this network")).toBeVisible();
  expect(writes).toEqual([]);
});

test("the defaults reach the next payment", async ({ page, customerPage }) => {
  await createMerchant(page);
  await openFromMenu(page, "Settings");
  const name = "Corner Barber";
  const thanks = "https://shop.example/thanks";
  const cart = "https://shop.example/cart";
  await page.getByLabel("Business name").fill(name);
  await page.getByRole("combobox", { name: "Payment link lifetime" }).click();
  await page.getByRole("option", { name: "7 days" }).click();
  await page.getByLabel("After a payment").fill(thanks);
  await page.getByLabel("Cancelled payment").fill(cart);
  await save(page);
  await expectSaved(page);

  await openFromMenu(page, "Payments");
  const before = Date.now();
  const link = await createPaymentLink(page, { sats: 25_000, reason: "Haircut and beard" });
  const after = Date.now();

  const response = await page.request.get(`/api/merchant/payments/${paymentIdOf(link)}`);
  const expiresAt = Date.parse((await response.json()).expiresAt);
  const lifetime = 7 * 24 * 60 * 60_000;
  expect(expiresAt).toBeGreaterThan(before + lifetime - 60_000);
  expect(expiresAt).toBeLessThan(after + lifetime + 60_000);

  // Read from the payment: the receipt, which links there, needs sats.
  const view = customerPage.waitForResponse(
    (answer) => new URL(answer.url()).pathname === `/api/pay/${paymentIdOf(link)}`
  );
  await customerPage.goto(link);
  expect((await (await view).json()).successUrl).toBe(thanks);
  await expect(customerPage.getByText(name, { exact: true })).toBeVisible();
  await expect(customerPage.getByRole("link", { name: `Back to ${name}` })).toHaveAttribute(
    "href",
    cart
  );
});
