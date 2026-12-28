// A dispute the merchant and the customer end themselves, before the reviewer decides.
import type { Page } from "@playwright/test";
import { unlock } from "./account";
import { signInAsAdmin } from "./admin";
import { DISPUTE_TIMEOUT_MS, reportProblem } from "./dispute";
import { ADMIN_USERNAME } from "./admin-session";
import {
  acceptRefund,
  createPaidPayment,
  expectRefunded,
  hasFaucetToken,
  offerRefund,
  openRefundOffer,
  paymentStatus,
  refundEverything,
  settles,
} from "./payment";
import { expect, test } from "./test";

// Real test sats, as in pay-payment.spec.ts. Of 2,000 the service fee takes 330.
const PAYMENT = { sats: 2_000, reason: "Haircut and beard" };
const SPLIT = { back: 800, kept: 870, fee: 330 };
const REASON = "The haircut never happened";

test.use({ mutinynet: true });
test.skip(!hasFaucetToken(), "needs test sats: run `pnpm faucet login` once");

/** The merchant's page, open since the payment, learns of the report by itself. */
async function expectUnderReview(page: Page) {
  await expect(paymentStatus(page, "Under review")).toBeVisible(settles);
}

/** This merchant's row of the admin's "Disputed" list, once the list is there: others have their own. */
async function disputeRow(adminPage: Page, business: string) {
  const disputes = adminPage.getByRole("table", { name: "Disputes" });
  await expect(disputes.or(adminPage.getByText("No open disputes"))).toBeVisible(settles);
  return disputes.getByRole("row", { name: business });
}

test("the merchant gives a disputed payment back", async ({ page, customerPage, wallet }) => {
  test.setTimeout(DISPUTE_TIMEOUT_MS);
  await createPaidPayment(page, customerPage, wallet, PAYMENT);
  await reportProblem(customerPage, REASON);
  await expectUnderReview(page);

  await refundEverything(page, PAYMENT.sats);
  // The word is there twice: the title, then the caption of the amount.
  await expect(paymentStatus(page, "Refunded").first()).toBeVisible(settles);

  // A receipt under review does not ask the gateway again by itself.
  await customerPage.reload();
  // All of it: no fee on a refund, also during a review.
  await expectRefunded(customerPage, "2,000 sats");
});

test("both agree on a part during the review", async ({
  page,
  customerPage,
  openBrowser,
  wallet,
}) => {
  test.setTimeout(DISPUTE_TIMEOUT_MS);
  const { business } = await createPaidPayment(page, customerPage, wallet, PAYMENT);
  await reportProblem(customerPage, REASON);
  await expectUnderReview(page);
  const adminPage = await openBrowser();
  await signInAsAdmin(adminPage);
  await expect(await disputeRow(adminPage, business)).toBeVisible(settles);

  await offerRefund(page, SPLIT);
  await expectUnderReview(page);

  await openRefundOffer(customerPage, business, SPLIT);
  await acceptRefund(customerPage, business, SPLIT);
  await expectRefunded(customerPage, "800 sats");
  await expect(paymentStatus(page, "Partially refunded")).toBeVisible(settles);

  await adminPage.reload();
  await unlock(adminPage, ADMIN_USERNAME);
  await expect(await disputeRow(adminPage, business)).toHaveCount(0);
});
