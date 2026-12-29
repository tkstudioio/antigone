// The receipt code is the only thing the customer needs: it opens the receipt, and the money of a refund.
import {
  createPaidPayment,
  expectRefunded,
  hasFaucetToken,
  openReceipt,
  openReceiptLink,
  paymentIdOf,
  PAYING_TIMEOUT_MS,
  receiptCodeOf,
  refundEverything,
} from "./payment";
import { expect, test } from "./test";
import { expectBalance } from "./wallet";

// Real test sats, as in pay-payment.spec.ts.
const PAYMENT = { sats: 2_000, reason: "Haircut and beard" };

test.use({ mutinynet: true });
test.skip(!hasFaucetToken(), "needs test sats: run `pnpm faucet login` once");

test("the receipt code opens the receipt and its refund anywhere", async ({
  page,
  customerPage,
  openBrowser,
  wallet,
}) => {
  test.setTimeout(PAYING_TIMEOUT_MS);
  const { business, link } = await createPaidPayment(page, customerPage, wallet, PAYMENT);
  const id = paymentIdOf(link);
  const code = await receiptCodeOf(customerPage, id);

  // Without the end of the link, which would let it read the order.
  const other = await openBrowser();
  await other.goto(`/pay/${id}`);
  const locked = other.getByRole("heading", { name: "Enter your receipt code" });
  const report = other.getByRole("button", { name: "Report a problem" });
  await expect(locked).toBeVisible();
  await expect(other.getByText(PAYMENT.reason)).toHaveCount(0);

  await openReceipt(other, code);
  await expect(report).toBeVisible();
  await expect(other.getByText(PAYMENT.reason)).toBeVisible();
  await expect(other.getByText(business).first()).toBeVisible();

  // The code is not kept: a reload asks for it again.
  await other.reload();
  await expect(locked).toBeVisible();
  await openReceipt(other, code);
  await expect(report).toBeVisible();

  await other.getByRole("button", { name: "Lock this receipt" }).click();
  await expect(locked).toBeVisible();
  await expect(report).toHaveCount(0);
  await expect(other.getByText(PAYMENT.reason)).toHaveCount(0);

  // The receipt link opens it with nothing to type.
  const third = await openBrowser();
  await openReceiptLink(third, link, code);
  await expect(third.getByRole("button", { name: "Report a problem" })).toBeVisible();
  await expect(third.getByRole("button", { name: "Save receipt" })).toBeVisible();

  await refundEverything(page, PAYMENT.sats);
  await other.reload();
  await expect(locked).toBeVisible();
  await openReceipt(other, code);
  await expectRefunded(other, "2,000 sats");

  const before = await wallet.balance();
  await other.getByLabel("Send to my wallet").fill(wallet.address);
  await other.getByRole("button", { name: "Send to my wallet" }).click();
  const confirm = other.getByRole("alertdialog", { name: "Send 2,000 sats?" });
  await expect(confirm).toContainText(wallet.address);
  await confirm.getByRole("button", { name: "Send", exact: true }).click();
  await expect(other.getByText("Sent. Nothing is left to collect.")).toBeVisible();
  await expectBalance(wallet.balance, before + PAYMENT.sats);
});
