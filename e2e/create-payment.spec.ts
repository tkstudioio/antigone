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
