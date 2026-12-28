import type { Page } from "@playwright/test";
import { openFromMenu } from "./account";
import {
  acceptRefund,
  createPaidPayment,
  expectRefunded,
  hasFaucetToken,
  offerRefund,
  openRefundOffer,
  PAYING_TIMEOUT_MS,
  refundEverything,
  settles,
} from "./payment";
import { expect, test } from "./test";

// Real test sats, as in pay-payment.spec.ts. Of 2,000 the service fee takes 330.
const PAYMENT = { sats: 2_000, reason: "Haircut and beard" };
const ITEMS = [
  { name: "Coffee", quantity: 2, price: 500 },
  { name: "Croissant", quantity: 1, price: 1_000 },
];
const SPLIT = { back: 800, kept: 870, fee: 330 };

test.use({ mutinynet: true });
test.skip(!hasFaucetToken(), "needs test sats: run `pnpm faucet login` once");

/** What the merchant is left with: the status on the page and in the list, and nothing more to refund. */
async function expectMerchantSees(page: Page, status: string, line: RegExp) {
  await expect(page.getByText(status, { exact: true }).first()).toBeVisible(settles);
  await expect(page.getByText(line)).toBeVisible();
  await expect(page.getByRole("button", { name: "Refund…" })).toBeHidden();
  await openFromMenu(page, "Payments");
  const row = page.getByRole("table", { name: "Payments" }).getByRole("row", { name: /Haircut/ });
  await expect(row).toContainText(status);
}

test("a merchant refunds the whole payment", async ({ page, customerPage, wallet }) => {
  test.setTimeout(PAYING_TIMEOUT_MS);
  await createPaidPayment(page, customerPage, wallet, PAYMENT);

  await refundEverything(page, PAYMENT.sats);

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

  await offerRefund(page, SPLIT);
  await expect(page.getByText("Paid", { exact: true }).first()).toBeVisible();

  await openRefundOffer(customerPage, business, SPLIT);
  await acceptRefund(customerPage, business, SPLIT);

  await expectRefunded(customerPage, "800 sats");
  await expectMerchantSees(page, "Partially refunded", /^800 sats went back to the customer/);
});

test("a merchant refunds one of the items", async ({ page, customerPage, wallet }) => {
  test.setTimeout(PAYING_TIMEOUT_MS);
  const { business } = await createPaidPayment(page, customerPage, wallet, { items: ITEMS });

  await offerRefund(page, SPLIT, "Croissant");

  await openRefundOffer(customerPage, business, SPLIT);
  await expect(customerPage.getByText(`${business} says it is for:`)).toBeVisible();
  // The receipt lists every line; only the offer's says what goes back.
  const offered = customerPage.getByRole("listitem").filter({ hasText: "800 sats back" });
  await expect(offered).toContainText("Croissant");
  await acceptRefund(customerPage, business, SPLIT);
  await expectRefunded(customerPage, "800 sats");

  for (const reader of [customerPage, page]) {
    const line = (name: string) => reader.getByRole("listitem").filter({ hasText: name });
    await expect(line("Croissant")).toContainText("800 sats refunded", settles);
    await expect(line("Coffee")).not.toContainText("refunded", { ignoreCase: true });
  }
});
