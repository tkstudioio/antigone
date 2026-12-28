// What anybody may do once a payment's time is up. Nobody runs the scheduled jobs here: these buttons are
// for when they do not run.
import type { Page } from "@playwright/test";
import type { TestWallet } from "../../scripts/lib/test-wallet";
import { openFromMenu, unlock } from "../account";
import { reportProblem } from "../dispute";
import {
  createPaidPayment,
  expectRefundWallet,
  hasFaucetToken,
  paymentStatus,
  PAYING_TIMEOUT_MS,
  settles,
} from "../payment";
import { expect, test } from "../test";
import { expectAvailable } from "../wallet";

// Real test sats, as in pay-payment.spec.ts. Of 2,000 the service fee takes 330.
const PAYMENT = { sats: 2_000, reason: "Haircut and beard" };

// The time to report a problem, then to decide on it (`global-setup.ts`), each with a minute to spare.
const REPORT_MS = 240_000;
const DECISION_MS = 180_000;

test.use({ mutinynet: true });
test.skip(!hasFaucetToken(), "needs test sats: run `pnpm faucet login` once");

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

/** Waits for the end of the time to report a problem, which the customer's page follows by itself. */
async function reportTimeEnds(customerPage: Page) {
  await expect(button(customerPage, "Report a problem")).toBeVisible(settles);
  await expect(button(customerPage, "Report a problem")).toBeHidden({ timeout: REPORT_MS });
}

/** On the merchant's page of the payment, once its time is up: loads it again, up to its open details. */
async function reopenDetails(page: Page, business: string) {
  // The buttons look at the clock only as the page loads.
  await page.reload();
  await unlock(page, business);
  await button(page, "Technical details").click();
}

/** The payout, from the open details of a payment whose time is up. */
async function claim(page: Page) {
  await button(page, "Claim now").click();
  await expect(page.getByText("Paid out to your wallet")).toBeVisible(settles);
  await expect(paymentStatus(page, "Paid out")).toBeVisible(settles);
}

/** The customer takes back a payment they reported and nobody decided on, once the time for it is up. */
async function takeUndecidedRefund(page: Page, customerPage: Page, wallet: TestWallet) {
  await createPaidPayment(page, customerPage, wallet, PAYMENT);
  await reportProblem(customerPage, "The haircut never happened");
  await button(customerPage, "Advanced").click();
  // It appears by itself.
  const refund = button(customerPage, "Get my refund now");
  await expect(refund).toBeVisible({ timeout: REPORT_MS + DECISION_MS });
  await refund.click();
}

test("the merchant collects", async ({ page, customerPage, wallet }) => {
  test.setTimeout(PAYING_TIMEOUT_MS + REPORT_MS);
  const { business } = await createPaidPayment(page, customerPage, wallet, PAYMENT);
  await button(page, "Technical details").click();
  const periodEnd = page.getByRole("term").filter({ hasText: "Review period ends" }).locator("..");
  const date = await periodEnd.getByRole("definition").innerText();
  await expect(button(page, "Claim now")).toBeDisabled();
  await expect(button(page, "Claim now").locator("..")).toContainText(`Opens ${date}`);

  await reportTimeEnds(customerPage);
  await reopenDetails(page, business);
  await claim(page);

  await openFromMenu(page, "Wallet");
  await expectAvailable(page, 1_670);
});

test("the customer pays the merchant out", async ({ page, customerPage, wallet }) => {
  test.setTimeout(PAYING_TIMEOUT_MS + REPORT_MS);
  const { business } = await createPaidPayment(page, customerPage, wallet, PAYMENT);
  await reportTimeEnds(customerPage);

  await button(customerPage, "Advanced").click();
  await button(customerPage, "Pay the merchant now").click();

  await expect(customerPage.getByRole("heading", { level: 1, name: "Completed" })).toBeVisible(
    settles
  );
  await expect(customerPage.getByText(`${business} has been paid`)).toBeVisible();
  await expect(button(customerPage, "Report a problem")).toBeHidden();

  // Not only the gateway's word: the money is there.
  await openFromMenu(page, "Wallet");
  await expectAvailable(page, 1_670);
});

test("nobody decides", async ({ page, customerPage, wallet }) => {
  test.setTimeout(PAYING_TIMEOUT_MS + REPORT_MS + DECISION_MS);
  await takeUndecidedRefund(page, customerPage, wallet);

  await expect(customerPage.getByText("Your refund is on its way")).toBeVisible(settles);
  await expect(customerPage.getByRole("heading", { level: 1, name: "Resolved" })).toBeVisible(
    settles
  );
  await expectRefundWallet(customerPage, "1,670 sats");
});

// So early in the money's seven days the operator charges 0.2%, which the app cannot pay.
test("a renewal the operator charges for is refused", async ({ page, customerPage, wallet }) => {
  test.setTimeout(PAYING_TIMEOUT_MS + REPORT_MS);
  const { business } = await createPaidPayment(page, customerPage, wallet, PAYMENT);
  await reportTimeEnds(customerPage);
  await reopenDetails(page, business);

  await button(page, "Renew now").click();
  await expect(
    page.getByText(
      /The operator charges \d+ sats for this renewal, which this app cannot pay yet: nothing was spent/
    )
  ).toBeVisible(settles);

  // The money is still there, and free to move.
  await claim(page);
});

// The app is wrong: "Claim now" stays disabled until the page is loaded again, and goes away with the money
// before it says "Paid out just now". Once fixed, make this part of "the merchant collects": the wallet has
// no sats for both fixmes.
test.fixme("the merchant's open page follows the payout", async ({
  page,
  customerPage,
  wallet,
}) => {
  test.setTimeout(PAYING_TIMEOUT_MS + REPORT_MS);
  await createPaidPayment(page, customerPage, wallet, PAYMENT);
  await button(page, "Technical details").click();
  await reportTimeEnds(customerPage);

  await expect(button(page, "Claim now")).toBeEnabled();
  await button(page, "Claim now").click();
  await expect(page.getByText("Paid out just now")).toBeVisible(settles);
});

// The app is wrong: the receipt says that the reviewer decided and the rest went to the merchant, but nobody
// decided and the rest is the service fee; and the button goes away before it says "Sent just now". Once
// fixed, make this part of "nobody decides".
test.fixme("the customer is told that nobody decided", async ({ page, customerPage, wallet }) => {
  test.setTimeout(PAYING_TIMEOUT_MS + REPORT_MS + DECISION_MS);
  await takeUndecidedRefund(page, customerPage, wallet);

  await expect(customerPage.getByRole("heading", { level: 1, name: "Resolved" })).toBeVisible(
    settles
  );
  // That title and the text under it come together.
  await expect(customerPage.getByText("The reviewer decided")).toBeHidden();
  await expect(customerPage.getByText("the rest went to")).toBeHidden();
  await expect(customerPage.getByText("Sent just now")).toBeVisible();
});
