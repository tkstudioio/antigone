import type { Page } from "@playwright/test";
import { createPaidPayment, hasFaucetToken, PAYING_TIMEOUT_MS, settles } from "./payment";
import { expect, test } from "./test";

// Real test sats, as in pay-payment.spec.ts. Of 2,000 the service fee takes 330.
const PAYMENT = { sats: 2_000, reason: "Haircut and beard" };

test.use({ mutinynet: true });
test.skip(!hasFaucetToken(), "needs test sats: run `pnpm faucet login` once");

/** The money is in the wallet of the customer's receipt, as their browser reads it from the network. */
async function expectRefunded(customerPage: Page, sats: string) {
  await expect(customerPage.getByRole("heading", { level: 1, name: "Refunded" })).toBeVisible(
    settles
  );
  await expect(customerPage.getByText(`${sats} is back with you`)).toBeVisible();
  await expect(customerPage.getByText("Your refund", { exact: true })).toBeVisible(settles);
  await expect(customerPage.getByRole("button", { name: "Report a problem" })).toBeHidden();
  await expect(customerPage.locator("p.text-3xl", { hasText: sats })).toBeVisible(settles);
}

/** What the merchant is left with: the status on the page and in the list, and nothing more to refund. */
async function expectMerchantSees(page: Page, status: string, line: RegExp) {
  await expect(page.getByText(status, { exact: true }).first()).toBeVisible(settles);
  await expect(page.getByText(line)).toBeVisible();
  await expect(page.getByRole("button", { name: "Refund…" })).toBeHidden();
  await page.getByRole("link", { name: "Payments", exact: true }).first().click();
  const row = page.getByRole("table", { name: "Payments" }).getByRole("row", { name: /Haircut/ });
  await expect(row).toContainText(status);
}

test("a merchant refunds the whole payment", async ({ page, customerPage, wallet }) => {
  test.setTimeout(PAYING_TIMEOUT_MS);
  await createPaidPayment(page, customerPage, wallet, PAYMENT);

  await page.getByRole("button", { name: "Refund…" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "Refund the customer" })).toBeVisible();
  await dialog.getByRole("button", { name: "Refund 2,000 sats" }).click();
  await expect(dialog.getByRole("heading", { name: "Refund sent" })).toBeVisible(settles);
  await dialog.getByRole("button", { name: "Done" }).click();

  // The merchant alone decides it: the customer has nothing to accept, and gets it all, with no fee.
  await customerPage.reload();
  await expectRefunded(customerPage, "2,000 sats");
  await expectMerchantSees(page, "Refunded", /^2,000 sats went back to the customer/);
});

test("a merchant offers part of the payment back and the customer accepts", async ({
  page,
  customerPage,
  wallet,
}) => {
  test.setTimeout(PAYING_TIMEOUT_MS);
  const { business } = await createPaidPayment(page, customerPage, wallet, PAYMENT);

  await page.getByRole("button", { name: "Refund…" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("radio", { name: "Part of it" }).click();
  await dialog.getByLabel("Back to the customer").fill("800");
  await dialog.getByRole("button", { name: "Review offer" }).click();
  await expect(dialog.getByRole("heading", { name: "Offer 800 sats back?" })).toBeVisible();
  for (const leg of ["870 sats", "800 sats", "330 sats"]) {
    await expect(dialog.getByText(leg, { exact: true })).toBeVisible();
  }
  await dialog.getByRole("button", { name: "Offer refund" }).click();
  await expect(dialog.getByRole("heading", { name: "Refund offered" })).toBeVisible(settles);
  await dialog.getByRole("button", { name: "Done" }).click();

  // Only an offer: nothing moves until the customer accepts it.
  await expect(page.getByText("Refund offer sent")).toBeVisible();
  await expect(page.getByText("Paid", { exact: true }).first()).toBeVisible();

  await customerPage.reload();
  await expect(customerPage.getByText(`${business} offered you a refund`)).toBeVisible();
  await expect(customerPage.getByText("870 sats", { exact: true })).toBeVisible();
  await customerPage.getByRole("button", { name: "Accept refund" }).click();
  const confirm = customerPage.getByRole("alertdialog");
  await expect(confirm).toContainText(`You get 800 sats back and ${business} gets 870 sats.`);
  await confirm.getByRole("button", { name: "Accept refund" }).click();

  await expectRefunded(customerPage, "800 sats");
  await expectMerchantSees(page, "Partially refunded", /^800 sats went back to the customer/);
});
