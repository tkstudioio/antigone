// The pay page against a link, or a gateway, that lies: it must say so and ask for no money.
import type { Page } from "@playwright/test";
import { createMerchant } from "./account";
import { sql } from "./database";
import { newArkadeAddress, newPubkey } from "./operator";
import { createPaymentLink, paymentIdOf, price } from "./payment";
import { OPERATOR_URL } from "./ports";
import { expect, test } from "./test";

const PAYMENT = { sats: 2_000, reason: "Haircut and beard" };
/** A failed read is retried three times before the page gives up. */
const AFTER_RETRIES = { timeout: 20_000 };

test.use({ operatorOffline: true });

/** A new merchant's payment; returns its link. */
async function newLink(page: Page) {
  await createMerchant(page);
  return createPaymentLink(page, PAYMENT);
}

const payButton = (page: Page) => page.getByRole("button", { name: `Pay ${price(PAYMENT.sats)}` });

const openInWallet = (page: Page) => page.getByRole("link", { name: "Open in wallet" });
const paymentQr = (page: Page) => page.getByRole("img", { name: "QR code of the payment request" });

/** Only after the refusal is on the page: before it, nothing is there to pay either. */
async function expectNothingToPay(page: Page) {
  await expect(page.getByRole("button", { name: /^Pay / })).toHaveCount(0);
  await expect(paymentQr(page)).toHaveCount(0);
  await expect(openInWallet(page)).toHaveCount(0);
}

const safetyCheckFailed = (page: Page) =>
  page.getByText("Don't pay — this payment didn't pass our safety check");

const notTheOrder = (page: Page) =>
  page.getByText("Don't pay: this is not the order your link was made for");

/** The gateway's answers at `url`, changed on their way to this browser. */
async function lie<T>(page: Page, url: string, change: (answer: T) => void) {
  await page.route(url, async (route) => {
    const response = await route.fetch();
    const answer = (await response.json()) as T;
    change(answer);
    await route.fulfill({ response, json: answer });
  });
}

test("a link without its last part", async ({ page, customerPage, openBrowser }) => {
  const link = await newLink(page);
  const whole = await openBrowser();
  await whole.goto(link);
  await expect(payButton(whole)).toBeVisible();

  await customerPage.goto(link.split("#")[0]);
  await expect(customerPage.getByText("This link is incomplete")).toBeVisible();
  await expect(customerPage.getByText(PAYMENT.reason)).toHaveCount(0);
  await expectNothingToPay(customerPage);
});

test("a link made for another order", async ({ page, customerPage, openBrowser }) => {
  const link = await newLink(page);
  const whole = await openBrowser();
  await whole.goto(link);
  await expect(payButton(whole)).toBeVisible();

  const other = link.replace(/#c=(.)/, (_, digit) => `#c=${digit === "0" ? "1" : "0"}`);
  expect(other).not.toBe(link);
  await customerPage.goto(other);
  await expect(notTheOrder(customerPage)).toBeVisible();
  await expect(customerPage.getByText(PAYMENT.reason)).toHaveCount(0);
  await expectNothingToPay(customerPage);
});

test("an order changed in the database", async ({ page, customerPage, allowErrors }) => {
  const link = await newLink(page);
  await customerPage.goto(link);
  await expect(payButton(customerPage)).toBeVisible();

  // The browser logs the refused read.
  allowErrors(/status of 409/);
  await sql("update payment set amount = amount + 1 where id = $1", [paymentIdOf(link)]);
  await customerPage.reload();
  await expect(notTheOrder(customerPage)).toBeVisible(AFTER_RETRIES);
  await expect(customerPage.getByText(PAYMENT.reason)).toHaveCount(0);
  await expectNothingToPay(customerPage);
});

test("an expired link", async ({ page, customerPage }) => {
  const link = await newLink(page);
  await customerPage.goto(link);
  await expect(payButton(customerPage)).toBeVisible();

  // Times are stored as UTC, without a zone.
  await sql(
    "update payment set expires_at = (now() at time zone 'utc') - interval '1 minute' where id = $1",
    [paymentIdOf(link)]
  );
  await customerPage.reload();
  await expect(customerPage.getByText("This payment link has expired")).toBeVisible();
  await expectNothingToPay(customerPage);
});

test("an unknown payment", async ({ customerPage, allowErrors }) => {
  allowErrors(/status of 404/);
  await customerPage.goto(`/pay/pay_${"0".repeat(32)}`);
  await expect(customerPage.getByText("Payment not found")).toBeVisible(AFTER_RETRIES);
  await expectNothingToPay(customerPage);
});

test("a contract that pays somebody else", async ({ page, customerPage }) => {
  const link = await newLink(page);
  const view = `**/api/pay/${paymentIdOf(link)}`;
  // No coin at any address: the page looks before it asks for money, and there is no operator here.
  await customerPage.route(`${OPERATOR_URL}/v1/indexer/vtxos?*`, (route) =>
    route.fulfill({ json: { vtxos: [] }, headers: { "access-control-allow-origin": "*" } })
  );
  const somebodyElse = newArkadeAddress();
  await lie<{ contract: { address: string } | null }>(customerPage, view, (answer) => {
    if (answer.contract) answer.contract.address = somebodyElse;
  });
  await customerPage.goto(link);
  await payButton(customerPage).click();

  await expect(safetyCheckFailed(customerPage)).toBeVisible();
  await customerPage.getByRole("button", { name: "Technical details" }).click();
  await expect(customerPage.getByRole("listitem")).toHaveText([
    "The address does not match the contract parameters",
  ]);
  await expectNothingToPay(customerPage);

  // The same contract, told as it is, is paid: the swapped address alone was refused.
  await customerPage.unroute(view);
  await customerPage.reload();
  await expect(paymentQr(customerPage)).toBeVisible();
  await expect(openInWallet(customerPage)).toBeVisible();
});

test("another reviewer than the one this browser knows", async ({ page, customerPage }) => {
  const link = await newLink(page);
  await customerPage.goto(link);
  await expect(payButton(customerPage)).toBeVisible();

  const config = "**/api/public/config";
  const another = newPubkey();
  let known = "";
  await lie<{ arbiterPubkey: string }>(customerPage, config, (answer) => {
    known = answer.arbiterPubkey;
    answer.arbiterPubkey = another;
  });
  await customerPage.reload();

  await expect(safetyCheckFailed(customerPage)).toBeVisible();
  await customerPage.getByRole("button", { name: "Technical details" }).click();
  await expect(customerPage.getByText("The independent reviewer's key changed.")).toContainText(
    `This browser trusts ${known}, but Antigone Pay now reports ${another}.`
  );
  await expectNothingToPay(customerPage);

  await customerPage.unroute(config);
  await customerPage.reload();
  await expect(payButton(customerPage)).toBeVisible();
});
