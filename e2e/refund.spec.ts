import type { Page } from "@playwright/test";
import { generateMnemonic, mnemonicToPrivateKey } from "@/lib/utils";
import { openTestWallet } from "../scripts/lib/test-wallet";
import { createMerchant, openFromMenu } from "./account";
import {
  acceptRefund,
  createPaidPayment,
  createPaymentLink,
  expectRefunded,
  hasFaucetToken,
  offerRefund,
  openReceipt,
  openRefundOffer,
  openSoldPayment,
  pay,
  paymentIdOf,
  PAYING_TIMEOUT_MS,
  receiptCodeOf,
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

test("a refund goes to the wallet the customer entered, with the page closed", async ({
  page,
  customerPage,
  openBrowser,
  wallet,
}) => {
  test.setTimeout(PAYING_TIMEOUT_MS);
  const own = await openTestWallet(mnemonicToPrivateKey(generateMnemonic(), ""));
  try {
    await createMerchant(page);
    const link = await createPaymentLink(page, PAYMENT);
    await customerPage.goto(link);
    await customerPage.getByRole("button", { name: /^Send refunds to my wallet/ }).click();
    const field = customerPage.getByLabel("Refund address");
    const payButton = customerPage.getByRole("button", { name: /^Pay / });
    await field.fill("tark1nobody");
    await expect(customerPage.getByText(/not valid on this network/)).toBeVisible();
    await expect(payButton).toBeDisabled();
    await field.fill(own.address);
    await expect(payButton).toBeEnabled();
    await pay(customerPage, wallet, PAYMENT.sats);
    await expect(customerPage.getByText(/^Refunds go to the wallet you chose/)).toBeVisible();
    const code = await receiptCodeOf(customerPage, paymentIdOf(link));
    await customerPage.close();

    await openSoldPayment(page, link);
    await refundEverything(page, PAYMENT.sats);
    await expect.poll(own.balance, settles).toBe(PAYMENT.sats);

    // A device with only the receipt code accepts that address because the customer signed it.
    const other = await openBrowser();
    await other.goto(link);
    await openReceipt(other, code);
    await expect(other.getByRole("heading", { level: 1, name: "Refunded" })).toBeVisible(settles);
    await other.getByRole("button", { name: "Checked on this device" }).click();
    await expect(other.getByText(/against what you signed/)).toBeVisible();
    await expect(other.getByText(own.address)).toBeVisible();
    await expect(other.getByText("Your refund", { exact: true })).toBeHidden();
  } finally {
    await own.close();
  }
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
