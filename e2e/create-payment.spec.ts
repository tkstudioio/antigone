import { createMerchant } from "./account";
import { createPaymentLink } from "./payment";
import { expect, test } from "./test";

// The merchant's wallet finds no working operator; creating a payment only needs the operator's info.
test.use({ operatorOffline: true });

test("a merchant creates a payment and the customer opens its link", async ({
  page,
  customerPage,
}) => {
  const business = await createMerchant(page);
  await expect(page.getByText("No payments yet")).toBeVisible();
  const link = await createPaymentLink(page, { sats: 25_000, reason: "Haircut and beard" });

  // The customer, on another device: the same order, ready to be paid.
  await customerPage.goto(link);
  await expect(customerPage.getByText(business)).toBeVisible();
  await expect(customerPage.getByText("Haircut and beard")).toBeVisible();
  await expect(customerPage.getByRole("button", { name: "Pay 25,000 sats" })).toBeEnabled();

  // The merchant finds it in the list. Opening the link has not started the payment.
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(dialog).toBeHidden();
  const row = page.getByRole("table", { name: "Payments" }).getByRole("row", { name: /Haircut/ });
  await expect(row).toContainText("25,000 sats");
  await expect(row).toContainText("Link not opened");
  await row.getByRole("link", { name: "Haircut and beard" }).click();
  await expect(page).toHaveURL(`/payments/${new URL(link).pathname.split("/").at(-1)}`);
  await expect(page.getByText("Haircut and beard").first()).toBeVisible();
});

// Creating a priced payment and showing its link need no rate (paying it does: currency.spec.ts).
test("a merchant who prices in euros takes a payment in euros", async ({ page }) => {
  await createMerchant(page, "Euro (€)");
  await page.getByRole("button", { name: "New payment" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: /A fixed total/ }).click();
  await dialog.getByLabel("Amount").fill("12,50");
  await dialog.getByRole("button", { name: "Continue" }).click();
  await expect(dialog.getByText("€12.50", { exact: true })).toBeVisible();
  await dialog.getByLabel("Payment reason").fill("Haircut");
  await dialog.getByRole("button", { name: "Create payment link" }).click();

  // The link is shown only if it is the one of the price typed here (its v2 pin).
  await expect(dialog.getByRole("heading", { name: "Waiting for the customer…" })).toBeVisible();
  await expect(dialog.getByText("€12.50", { exact: true })).toBeVisible();
  await expect(dialog.getByRole("img", { name: "QR code of the payment link" })).toBeVisible();
  await expect(dialog.getByLabel("Payment link")).toHaveValue(/\/pay\/pay_[0-9a-f]{32}#c=/);

  // Nobody opened the link: the list and the payment show the price, with no sats to show yet.
  await page.keyboard.press("Escape");
  const row = page.getByRole("table", { name: "Payments" }).getByRole("row", { name: /Haircut/ });
  await expect(row.getByRole("cell", { name: "€12.50", exact: true })).toBeVisible();
  await row.getByRole("link", { name: /Haircut/ }).click();
  await expect(page.getByRole("status").getByText("€12.50", { exact: true })).toBeVisible();
});
