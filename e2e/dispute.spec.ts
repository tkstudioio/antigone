import type { Page } from "@playwright/test";
import { unlock } from "./account";
import { signInAsAdmin } from "./admin";
import { chatMessage, DISPUTE_TIMEOUT_MS, reportProblem, say } from "./dispute";
import { ADMIN_USERNAME } from "./admin-session";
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

/** The dispute's page after the 50-50 verdict: the record, how the network says it ended, nothing to decide. */
async function expectClosedByVerdict(adminPage: Page) {
  await expect(adminPage.getByText("Verdict signed", { exact: true })).toBeVisible(settles);
  await expect(adminPage.getByText("Buyer 835 sats, transaction")).toBeVisible();
  await expect(adminPage.getByText("This dispute is closed", { exact: true })).toBeVisible({
    timeout: 120_000, // the page reads the coin again once a minute
  });
  await expect(adminPage.getByText("split by a verdict signed with your key")).toBeVisible();
  await expect(adminPage.getByRole("button", { name: "Review verdict" })).toBeHidden();
  await expect(adminPage.getByRole("link", { name: "Go to verdict" })).toBeHidden();
  await expect(adminPage.getByText("Under review", { exact: true })).toBeHidden();
}

test("the reviewer splits a disputed payment", async ({
  page,
  customerPage,
  openBrowser,
  wallet,
}) => {
  test.setTimeout(DISPUTE_TIMEOUT_MS);
  const payment = await createPaidPayment(page, customerPage, wallet, PAYMENT);

  await reportProblem(customerPage, REASON);
  await expect(customerPage.getByRole("button", { name: "Report a problem" })).toBeHidden();
  await expect(paymentStatus(page, "Under review")).toBeVisible(settles);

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

  await splitInHalf(adminPage);
  await expect(adminPage.getByText("Verdict signed and sent")).toBeVisible(settles);
  await expectClosedByVerdict(adminPage);

  // The money itself, as the customer's browser finds it: not a status of the gateway.
  await expectRefundWallet(customerPage, "835 sats");
  await expect(paymentStatus(page, "Review closed")).toBeVisible(settles);

  // Once the gateway knows it too, the admin still finds the verdict and the conversation.
  await adminPage.reload();
  await unlock(adminPage, ADMIN_USERNAME);
  await expectClosedByVerdict(adminPage);
  for (const { text } of messages) await expect(chatMessage(adminPage, text)).toBeVisible(settles);
});
