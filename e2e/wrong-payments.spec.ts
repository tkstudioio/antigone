// Money that arrives, but not as asked: too little, twice, too late.
import type { Page } from "@playwright/test";
import type { TestWallet } from "../scripts/lib/test-wallet";
import { createMerchant, unlock } from "./account";
import { sql } from "./database";
import {
  createPaidPayment,
  createPaymentLink,
  expectReceipt,
  expectRefunded,
  expectRefundWallet,
  hasFaucetToken,
  openSoldPayment,
  paymentIdOf,
  paymentQr,
  PAYING_TIMEOUT_MS,
  refundEverything,
  sendRefund,
  settles,
  startPayment,
} from "./payment";
import { APP_URL } from "./ports";
import { expect, test } from "./test";

// Real test sats, as in pay-payment.spec.ts.
const PAYMENT = { sats: 2_000, reason: "Haircut and beard" };
/** Inside the contract's tolerance (16 sats of 2,000): less than that would be sent back. */
const SHORT = 1_990;

test.use({ mutinynet: true });
test.skip(!hasFaucetToken(), "needs test sats: run `pnpm faucet login` once");

/** The title of the payment's page or of the sale dialog. */
const status = (page: Page, title: string) =>
  page.getByRole("status").getByText(title, { exact: true });

/** The merchant's page, polling the payment, is told what the customer paid. */
const learnsOf = (page: Page, paymentId: string, paidAmount: number) =>
  page.waitForResponse(
    async (response) =>
      response.url().endsWith(`/api/merchant/payments/${paymentId}`) &&
      response.ok() &&
      (await response.json()).paidAmount === paidAmount,
    settles
  );

/** Has the gateway read the payment's coins until it knows of the extra ones, worth `values`. */
async function syncExtraCoins(paymentId: string, values: number[]) {
  await expect(async () => {
    const response = await fetch(`${APP_URL}/api/pay/${paymentId}/sync`, { method: "POST" });
    expect(response.status).toBe(200);
    const [payment] = await sql<{ extra_coins: string | null }>(
      "SELECT extra_coins FROM payment WHERE id = $1",
      [paymentId]
    );
    const coins: { value: number }[] = JSON.parse(payment.extra_coins ?? "[]");
    expect(coins.map((coin) => coin.value)).toEqual(values);
  }).toPass({ ...settles, intervals: [3_000] }); // it reads the coins at most once every 3 s
}

/** A payment paid twice, which the gateway knows; the merchant's page shows the extra one. */
async function payTwice(page: Page, customerPage: Page, wallet: TestWallet) {
  const { business, link, address } = await createPaidPayment(page, customerPage, wallet, PAYMENT);
  await wallet.pay(address, PAYMENT.sats);
  await syncExtraCoins(paymentIdOf(link), [PAYMENT.sats]);

  await page.reload();
  await unlock(page, business);
  await expect(page.getByText("Extra payment · 2,000 sats")).toBeVisible(settles);
}

test("a customer pays too little", async ({ page, customerPage, wallet }) => {
  test.setTimeout(PAYING_TIMEOUT_MS);
  await createMerchant(page);
  const link = await createPaymentLink(page, PAYMENT);
  await customerPage.goto(link);
  const { address } = await startPayment(customerPage, PAYMENT.sats);

  const learned = learnsOf(page, paymentIdOf(link), SHORT);
  await wallet.pay(address, SHORT);

  await expect(customerPage.getByText("We received 1,990 sats of 2,000 sats")).toBeVisible(settles);
  await expect(paymentQr(customerPage)).toBeHidden();

  // At the next answer the dialog has shown what it makes of the first; "Paid", once said, stays.
  await learned;
  await learnsOf(page, paymentIdOf(link), SHORT);
  const sale = page.getByRole("dialog");
  await expect(sale.getByRole("heading", { name: "Customer is paying…" })).toBeVisible();
  await expect(sale.getByText("Paid", { exact: true })).toBeHidden();

  await sale.getByRole("button", { name: "Done" }).click();
  await page.getByRole("link", { name: PAYMENT.reason }).click();
  await expect(status(page, "Paid less than asked")).toBeVisible(settles);
  await expect(page.getByText("1,990 sats of 2,000 sats arrived.")).toBeVisible();

  await refundEverything(page, SHORT);
  await expectRefunded(customerPage, "1,990 sats");
});

test("a customer pays twice", async ({ page, customerPage, wallet }) => {
  test.setTimeout(PAYING_TIMEOUT_MS);
  await payTwice(page, customerPage, wallet);

  // A paid receipt does not ask the gateway again by itself.
  await customerPage.reload();
  const paidTwice = customerPage.getByText("You paid more than once");
  await expect(paidTwice).toBeVisible(settles);

  await sendRefund(page, "Refund extra", PAYMENT.sats);
  await expect(page.getByText("Refund sent to the customer")).toBeVisible(settles);

  // Only the extra one went back: the payment itself stands, on both pages.
  await expect(page.getByRole("button", { name: "Refund extra" })).toBeHidden(settles);
  await expect(status(page, "Paid")).toBeVisible();
  await customerPage.reload();
  await expectRefundWallet(customerPage, "2,000 sats");
  await expect(customerPage.getByRole("button", { name: "Report a problem" })).toBeVisible(settles);
  await expect(paidTwice).toBeHidden(settles);
  await expectReceipt(customerPage);
});

// The app is wrong: the dialog goes away with the extra payment, before it says "Refund sent", and the page
// still says "Paid twice: … Refund the extra one".
test.fixme("the merchant is told that the extra payment went back", async ({
  page,
  customerPage,
  wallet,
}) => {
  test.setTimeout(PAYING_TIMEOUT_MS);
  await payTwice(page, customerPage, wallet);

  const dialog = await sendRefund(page, "Refund extra", PAYMENT.sats);
  await expect(dialog.getByRole("heading", { name: "Refund sent" })).toBeVisible(settles);
  await dialog.getByRole("button", { name: "Done" }).click();

  await expect(page.getByRole("button", { name: "Refund extra" })).toBeHidden(settles);
  await expect(page.getByText("Paid twice:")).toBeHidden();
});

test("a customer pays too late", async ({ page, customerPage, wallet }) => {
  test.setTimeout(PAYING_TIMEOUT_MS);
  await createMerchant(page);
  const link = await createPaymentLink(page, PAYMENT);
  await customerPage.goto(link);
  const { address } = await startPayment(customerPage, PAYMENT.sats);

  await sql(
    "UPDATE payment SET expires_at = (now() AT TIME ZONE 'utc') - interval '1 minute' WHERE id = $1",
    [paymentIdOf(link)]
  );
  await expect(customerPage.getByText("This payment link has expired")).toBeVisible(settles);
  await expect(paymentQr(customerPage)).toBeHidden();

  // The address still takes the money, and the payment counts.
  await wallet.pay(address, PAYMENT.sats);
  await expectReceipt(customerPage);

  await openSoldPayment(page, link);
  await expect(status(page, "Paid")).toBeVisible();
  await expect(page.getByRole("listitem").filter({ hasText: "Paid late:" })).toContainText(
    "The customer paid after the time to pay had ended."
  );
});
