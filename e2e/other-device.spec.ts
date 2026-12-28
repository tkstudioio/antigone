// A buyer who moves to another device before paying: the receipt code carries the payment there.
import type { Page } from "@playwright/test";
import { parseStoredLink } from "@/lib/checkout-key";
import { formatReceiptCode, newReceiptCode } from "@/lib/receipt-code";
import { createMerchant, fillSecret } from "./account";
import {
  createPaymentLink,
  hasFaucetToken,
  openInWallet,
  paymentIdOf,
  paymentQr,
  receiptCodeOf,
  startPayment,
} from "./payment";
import { expect, test } from "./test";

const PAYMENT = { sats: 2_000, reason: "Haircut and beard" };

// The pay page asks mutinynet about the coins before it shows what to pay; no sats move.
test.use({ mutinynet: true });
test.skip(!hasFaucetToken(), "needs test sats: run `pnpm faucet login` once");

async function openReceipt(page: Page, code: string) {
  await fillSecret(page.getByLabel("Receipt code"), code, "the receipt code");
  await page.getByRole("button", { name: "Open receipt" }).click();
}

/** Still in the right format: the last character belongs to the check group, which then refuses it. */
const mistyped = (code: string) => code.slice(0, -1) + (code.endsWith("0") ? "1" : "0");

test("a payment started on one device continues on another", async ({
  page,
  customerPage,
  openBrowser,
}) => {
  await createMerchant(page);
  const link = await createPaymentLink(page, PAYMENT);
  const id = paymentIdOf(link);
  await customerPage.goto(link);
  const { request } = await startPayment(customerPage, PAYMENT.sats);
  const code = await receiptCodeOf(customerPage, id);

  const other = await openBrowser();
  await other.goto(link);
  await expect(
    other.getByRole("heading", { name: "This payment was started on another device" })
  ).toBeVisible();
  // It kept the link it opened, and no key.
  const stored = await other.evaluate((key) => localStorage.getItem(key), `pay:${id}`);
  expect(parseStoredLink(stored) !== null, "a link is stored").toBe(true);
  // The count only: the records hold receipt codes.
  expect(JSON.parse(stored!).keys.length, "keys stored").toBe(0);
  await expect(paymentQr(other)).toHaveCount(0);
  await expect(openInWallet(other)).toHaveCount(0);

  await openReceipt(other, mistyped(code));
  await expect(other.getByText("Check the code for a typo")).toBeVisible();

  await openReceipt(other, formatReceiptCode(newReceiptCode()));
  await expect(
    other.getByRole("heading", { name: "That code belongs to a different payment" })
  ).toBeVisible();
  await expect(paymentQr(other)).toHaveCount(0);
  await expect(openInWallet(other)).toHaveCount(0);

  await openReceipt(other, code);
  await expect(paymentQr(other)).toBeVisible();
  await expect(openInWallet(other)).toHaveAttribute("href", request);
});
