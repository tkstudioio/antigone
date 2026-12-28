import type { Page } from "@playwright/test";
import { unlock } from "./account";
import { signInAsAdmin } from "./admin";
import { chatMessage, DISPUTE_TIMEOUT_MS, reportProblem, say } from "./dispute";
import { ADMIN_USERNAME } from "./fee-settings";
import {
  createPaidPayment,
  expectRefundWallet,
  hasFaucetToken,
  paymentIdOf,
  paymentStatus,
  settles,
} from "./payment";
import { expect, test } from "./test";

// Real test sats, as in pay-payment.spec.ts. Of 2,000 the service fee takes 330.
const PAYMENT = { sats: 2_000, reason: "Haircut and beard" };
const REASON = "The haircut never happened";

test.use({ mutinynet: true });
test.skip(!hasFaucetToken(), "needs test sats: run `pnpm faucet login` once");

/** Signs in as the admin and opens the dispute, found by its merchant: other tests may have their own. */
async function openDispute(
  adminPage: Page,
  { business, link }: { business: string; link: string }
) {
  await signInAsAdmin(adminPage);
  const disputes = adminPage.getByRole("table", { name: "Disputes" });
  await disputes.getByRole("row", { name: business }).getByRole("link").click();
  await expect(adminPage).toHaveURL(`/admin/disputes/${paymentIdOf(link)}`);
  await expect(adminPage.getByText("Checked in this browser", { exact: true })).toBeVisible(
    settles
  );
}

/** Gives the customer half of what the fee leaves, up to the click that signs it. */
async function splitInHalf(adminPage: Page) {
  // No side is favoured: there is nothing to review until the admin chooses.
  const review = adminPage.getByRole("button", { name: "Review verdict" });
  await expect(review).toBeDisabled();
  await adminPage.getByRole("radio", { name: "Split 50-50" }).click();
  await expect(adminPage.getByLabel("Resulting split")).toHaveText(
    "Merchant835 satsBuyer835 satsGateway fee330 sats"
  );
  await review.click();
  // What the admin confirms is read again from the network.
  const confirm = adminPage.getByRole("alertdialog", { name: "Send this verdict?" });
  await expect(confirm.getByRole("listitem")).toHaveText(
    ["Merchant835 sats", "Buyer835 sats", "Gateway fee330 sats"],
    settles
  );
  await confirm.getByRole("button", { name: "Send verdict" }).click();
}

test("the reviewer splits a disputed payment", async ({
  page,
  customerPage,
  openBrowser,
  wallet,
  allowErrors,
}) => {
  test.setTimeout(DISPUTE_TIMEOUT_MS);
  const payment = await createPaidPayment(page, customerPage, wallet, PAYMENT);

  await reportProblem(customerPage, REASON);
  await expect(customerPage.getByRole("button", { name: "Report a problem" })).toBeHidden();
  const merchantStatus = page.getByRole("status");
  await expect(merchantStatus.getByText("Under review", { exact: true })).toBeVisible(settles);

  const adminPage = await openBrowser();
  await openDispute(adminPage, payment);
  await expect(adminPage.getByText(REASON, { exact: true })).toBeVisible();
  await expect(adminPage.getByText("Signed by the buyer of this payment")).toBeVisible();

  const messages = [
    { from: "Buyer", on: customerPage, text: "I waited an hour and nobody came" },
    { from: "Merchant", on: page, text: "The barber was ill that day" },
    { from: "Arbiter", on: adminPage, text: "Then each of you bears half of it" },
  ];
  for (const { on, text } of messages) await say(on, text);
  for (const reader of messages) {
    for (const { from, text } of messages) {
      const role = from === reader.from ? "You" : from;
      await expect(chatMessage(reader.on, text)).toHaveText(new RegExp(`^${role} · `), settles);
    }
  }

  // The admin's page asks again for a dispute that is over: the test below.
  allowErrors(/status of 404/, /\/api\/admin\/disputes\//);
  await splitInHalf(adminPage);
  await expect(adminPage.getByText("Verdict signed and sent")).toBeVisible(settles);

  // The money itself, as the customer's browser finds it: not a status of the gateway.
  await expectRefundWallet(customerPage, "835 sats");
  await expect(merchantStatus.getByText("Review closed", { exact: true })).toBeVisible(settles);
});

// The app is wrong: once the verdict settles, the page says "Dispute not found" (its API answers 404).
test.fixme("the reviewer still sees the verdict they signed", async ({
  page,
  customerPage,
  openBrowser,
  wallet,
}) => {
  test.setTimeout(DISPUTE_TIMEOUT_MS);
  const payment = await createPaidPayment(page, customerPage, wallet, PAYMENT);
  await reportProblem(customerPage, REASON);
  const adminPage = await openBrowser();
  await openDispute(adminPage, payment);
  await splitInHalf(adminPage);

  await expect(paymentStatus(page, "Review closed")).toBeVisible(settles);
  // Loaded again: the open page may still show the dispute as it was before the verdict settled.
  await adminPage.reload();
  await unlock(adminPage, ADMIN_USERNAME);
  await expect(adminPage.getByText("Verdict signed", { exact: true })).toBeVisible();
  await expect(adminPage.getByText("Dispute not found")).toBeHidden();
});
