// Lightning swaps with the mutinynet solver, which is somebody else's service: when it does not answer or
// has no route, these tests fail and the app is not at fault. Its fee can change, so none is written here.
import type { Page } from "@playwright/test";
import { invoiceSats } from "@/lib/lightning/guards";
import { FaucetError, payInvoice } from "../../scripts/lib/faucet";
import { createMerchant, openFromMenu } from "../account";
import {
  createPaidPayment,
  createPaymentLink,
  expectReceipt,
  expectRefunded,
  hasFaucetToken,
  openSoldPayment,
  PAYING_TIMEOUT_MS,
  price,
  refundEverything,
  startPayment,
} from "../payment";
import { expect, test } from "../test";
import {
  activity,
  createLightningDeposit,
  depositFrom,
  expectAvailable,
  expectDeposit,
  expectEmptyHistory,
  openNewWallet,
  openWithdraw,
  readSats,
} from "../wallet";

const PAYMENT = { sats: 2_000, reason: "Haircut and beard" };

test.use({ mutinynet: true });
test.skip(!hasFaucetToken(), "needs test sats: run `pnpm faucet login` once");

/** Measured: 45 s from one wallet to the other. */
const swaps = { timeout: 120_000 };

/** The amount next to a label of a review. */
const row = async (review: ReturnType<Page["getByRole"]>, label: string) => {
  const value = review.getByRole("term").filter({ hasText: label }).locator("+ dd");
  const [sats] = await readSats(value, /^([\d,]+) sats$/);
  return sats;
};

/**
 * From a wallet outside the app. The faucet answers once the swap is settled, which can take longer than it
 * is given: the page then says whether it paid, and the report why it may not have.
 */
async function payFromOutside(bolt11: string) {
  try {
    await payInvoice(bolt11);
  } catch (error) {
    if (!(error instanceof FaucetError && error.maybePaid)) throw error;
    test.info().annotations.push({ type: "faucet", description: error.message });
  }
}

/** On the pay page, already open: starts the payment, up to the invoice of its Lightning tab. */
async function startLightningPayment(customerPage: Page, sats: number) {
  await startPayment(customerPage, sats);
  await customerPage.getByRole("radio", { name: "Lightning" }).click();
  const quote = customerPage.getByText(/^Lightning fee:/);
  const [fee, total] = await readSats(
    quote,
    /^Lightning fee: ([\d,]+) sats .+ You pay ([\d,]+) sats in total/
  );
  expect(total).toBe(sats + fee);
  await expect(quote).toContainText(`the merchant receives the full ${price(sats)}.`);

  await customerPage.getByRole("button", { name: "Get Lightning invoice" }).click();
  await expect(
    customerPage.getByRole("img", { name: "QR code of the Lightning invoice" })
  ).toBeVisible();
  const [asks, amount, onTop] = await readSats(
    customerPage.getByText(/^Pay exactly/),
    /^Pay exactly ([\d,]+) sats \(([\d,]+) sats \+ ([\d,]+) sats fee\)$/
  );
  expect(amount).toBe(sats);
  expect(asks).toBe(sats + onTop);
  const bolt11 = (await customerPage.getByTitle(/^lntbs/).getAttribute("title"))!;
  expect(invoiceSats(bolt11)).toBe(asks);
  return bolt11;
}

test("a customer pays with Lightning", async ({ page, customerPage }) => {
  test.setTimeout(PAYING_TIMEOUT_MS);
  await createMerchant(page);
  const link = await createPaymentLink(page, PAYMENT);
  await customerPage.goto(link);

  await payFromOutside(await startLightningPayment(customerPage, PAYMENT.sats));

  // The customer's browser collects the sats and pays the merchant's contract with them, by itself.
  await expectReceipt(customerPage);
  await openSoldPayment(page, link);
});

test("a customer reloads the page before paying the invoice", async ({ page, customerPage }) => {
  test.setTimeout(PAYING_TIMEOUT_MS);
  await createMerchant(page);
  const link = await createPaymentLink(page, { ...PAYMENT, sats: 700 });
  await customerPage.goto(link);
  const bolt11 = await startLightningPayment(customerPage, 700);

  await customerPage.reload();
  await expect(customerPage.getByTitle(bolt11)).toBeVisible();
  await payFromOutside(bolt11);

  await expectReceipt(customerPage);
  await openSoldPayment(page, link);
});

test("an invoice the page can no longer follow is never called unpaid", async ({
  page,
  customerPage,
}) => {
  await createMerchant(page);
  const link = await createPaymentLink(page, { ...PAYMENT, sats: 700 });
  await customerPage.goto(link);
  const bolt11 = await startLightningPayment(customerPage, 700);

  // What a browser holds of an invoice made before the covenants were stored.
  await customerPage.evaluate(() => {
    const key = Object.keys(localStorage).find((k) => /^ln:.*:contracts$/.test(k));
    if (!key) throw new Error("no covenant was stored");
    localStorage.removeItem(key);
  });
  await customerPage.reload();
  await expect(
    customerPage.getByText(/can.t tell whether your last Lightning invoice/)
  ).toBeVisible();
  await expect(customerPage.getByTitle(bolt11)).toBeHidden();
  await customerPage.getByRole("button", { name: /new invoice/ }).click();
  await expect(customerPage.getByText(/^Pay exactly/)).toBeVisible({ timeout: 60_000 });
});

test("one merchant withdraws to the invoice of another", async ({ page, openBrowser, wallet }) => {
  test.setTimeout(PAYING_TIMEOUT_MS + swaps.timeout);
  await depositFrom(wallet, page, 5_000);
  const other = await openBrowser();
  await openNewWallet(other);
  const deposit = await createLightningDeposit(other, 2_000);

  const withdrawal = await openWithdraw(page, "Lightning");
  await withdrawal.getByLabel("Lightning invoice").fill(deposit.bolt11);
  await expect(withdrawal.getByText(`Invoice for ${price(deposit.asks)}`)).toBeVisible();
  await withdrawal.getByRole("button", { name: "Continue" }).click();
  const send = withdrawal.getByRole("button", { name: `Withdraw ${price(deposit.asks)}` });
  await expect(send).toBeVisible();
  const leaves = await row(withdrawal, "Leaves your wallet");
  const stays = await row(withdrawal, "Stays in your wallet");
  expect(leaves).toBe(deposit.asks + (await row(withdrawal, "Lightning fee")));
  expect(leaves + stays).toBe(5_000);
  await send.click();

  await expect(withdrawal.getByRole("status")).toContainText(
    `Withdrawal sent${price(deposit.asks)}`,
    swaps
  );
  await expectDeposit(deposit.dialog, 2_000);
  await withdrawal.getByRole("button", { name: "Done" }).click();
  await deposit.dialog.getByRole("button", { name: "Done" }).click();
  await expectAvailable(page, stays);
  await expectAvailable(other, 2_000);
  await expect(activity(page, "Sent over Lightning")).toContainText(`−${price(leaves)}`);
  await expect(activity(other, "Received over Lightning")).toContainText(`+${price(2_000)}`);
});

test("a customer sends a refund to Lightning", async ({ page, customerPage, wallet }) => {
  test.setTimeout(PAYING_TIMEOUT_MS + swaps.timeout);
  await createPaidPayment(page, customerPage, wallet, PAYMENT);
  await refundEverything(page, PAYMENT.sats);
  await customerPage.reload();
  await expectRefunded(customerPage, price(PAYMENT.sats));

  const [most] = await readSats(
    customerPage.getByText("Invoice amount to send everything (sats)").locator("+ p"),
    /^([\d,]+)$/
  );
  // The merchant's own wallet makes the invoice. It asks for the deposit and a fee on top, which a first
  // one tells. The fee grows with the amount, by a sat at most here: the second asks for what the card says,
  // or a sat less.
  await openFromMenu(page, "Wallet");
  await expectEmptyHistory(page);
  const first = await createLightningDeposit(page, most);
  await first.dialog.getByRole("button", { name: "Close" }).click();
  const sats = most - (first.asks - most);
  const deposit = await createLightningDeposit(page, sats);
  expect([most - 1, most]).toContain(deposit.asks);

  await customerPage.getByLabel("Lightning invoice or address").fill(deposit.bolt11);
  await customerPage.getByRole("button", { name: "Review Lightning payment" }).click();
  const review = customerPage.getByRole("alertdialog", {
    name: `Send ${price(deposit.asks)} over Lightning?`,
  });
  await expect(review).toBeVisible();
  const leaves = await row(review, "Leaves this wallet");
  const fee = await row(review, "Lightning fee");
  expect(await row(review, "The recipient gets")).toBe(deposit.asks);
  expect(leaves).toBe(deposit.asks + fee);
  expect(leaves + (await row(review, "Stays in this wallet"))).toBe(PAYMENT.sats);
  await review.getByRole("button", { name: "Send", exact: true }).click();

  await expect(
    customerPage.getByText(`Sent ${price(deposit.asks)} over Lightning (fee ${price(fee)}).`)
  ).toBeVisible(swaps);
  await expectDeposit(deposit.dialog, sats);
});
