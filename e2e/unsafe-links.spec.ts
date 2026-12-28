// The pay page against a link, or a gateway, that lies: it must say so and ask for no money.
import type { Page } from "@playwright/test";
import { addressToScript } from "@/lib/ark/address";
import { getOperatorInfo } from "@/lib/ark/operator";
import { deriveContract } from "@/lib/contract/derive";
import type { PaymentParams } from "@/lib/contract/params";
import { MISMATCH_LABELS } from "@/lib/contract/verify";
import { createMerchant } from "./account";
import { sql } from "./database";
import { newArkadeAddress, newPubkey } from "./operator";
import { createPaymentLink, openInWallet, paymentIdOf, paymentQr, price } from "./payment";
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

const copyButtons = (page: Page) =>
  ["Copy payment request", "Copy address"].map((name) => page.getByRole("button", { name }));

/** Only after the refusal is on the page: before it, nothing is there to pay either. */
async function expectNothingToPay(page: Page) {
  await expect(page.getByRole("button", { name: /^Pay / })).toHaveCount(0);
  // Either QR: of the request or of the address alone.
  await expect(page.getByRole("img", { name: /^QR code of the payment/ })).toHaveCount(0);
  await expect(openInWallet(page)).toHaveCount(0);
  for (const button of copyButtons(page)) await expect(button).toHaveCount(0);
}

const safetyCheckFailed = (page: Page) =>
  page.getByText("Don't pay — this payment didn't pass our safety check");

const notTheOrder = (page: Page) =>
  page.getByText("Don't pay: this is not the order your link was made for");

/** The gateway's answers at `url`, changed on their way to this browser. */
async function lie<T>(page: Page, url: string, change: (answer: T) => void | Promise<void>) {
  await page.route(url, async (route) => {
    const response = await route.fetch();
    const answer = (await response.json()) as T;
    await change(answer);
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
  const id = paymentIdOf(link);
  await sql("update payment set amount = amount + 1 where id = $1", [id]);
  // The page says the same when the link's pin alone catches it: the gateway must refuse too.
  const answer = customerPage.waitForResponse(
    (response) => new URL(response.url()).pathname === `/api/pay/${id}`
  );
  await customerPage.reload();
  expect((await answer).status()).toBe(409);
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
  allowErrors(/status of 404/, /\/api\/pay\/pay_0+$/);
  const zeros = "0".repeat(32);
  await customerPage.goto(`/pay/pay_${zeros}#c=${zeros}.${zeros}`);
  await expect(customerPage.getByText("Payment not found")).toBeVisible(AFTER_RETRIES);
  await expectNothingToPay(customerPage);
});

/** Two more answers of the gateway, which the page asks for every 10 s: at the second it has shown the first. */
async function askAgainTwice(page: Page, url: string) {
  for (let i = 0; i < 2; i++) {
    const answer = page.waitForResponse(url);
    await page.clock.fastForward(10_000);
    await answer;
  }
}

type Contract = { address: string; params: PaymentParams };

/**
 * A customer starts to pay while the gateway tells their browser another contract: refused for
 * `mismatch` alone, and the same contract, told as it is, is then paid.
 */
async function expectContractRefused(
  page: Page,
  customerPage: Page,
  swap: (contract: Contract) => void | Promise<void>,
  mismatch: string
) {
  const link = await newLink(page);
  const view = `**/api/pay/${paymentIdOf(link)}`;
  // No coin at any address: the page looks before it asks for money, and there is no operator here.
  await customerPage.route(`${OPERATOR_URL}/v1/indexer/vtxos?*`, (route) =>
    route.fulfill({ json: { vtxos: [] }, headers: { "access-control-allow-origin": "*" } })
  );
  await lie<{ contract: Contract | null }>(customerPage, view, async (answer) => {
    if (answer.contract) await swap(answer.contract);
  });
  await customerPage.clock.install();
  await customerPage.goto(link);
  await payButton(customerPage).click();

  await expect(safetyCheckFailed(customerPage)).toBeVisible();
  await customerPage.getByRole("button", { name: "Technical details" }).click();
  await expect(customerPage.getByRole("listitem")).toHaveText([MISMATCH_LABELS[mismatch]]);
  await expectNothingToPay(customerPage);
  await askAgainTwice(customerPage, view);
  await expect(safetyCheckFailed(customerPage)).toBeVisible();
  await expectNothingToPay(customerPage);

  // The swap alone was refused.
  await customerPage.unroute(view);
  await customerPage.reload();
  await expect(paymentQr(customerPage)).toBeVisible();
  await expect(openInWallet(customerPage)).toBeVisible();
  for (const button of copyButtons(customerPage)) await expect(button).toBeVisible();
}

test("a contract that pays somebody else", async ({ page, customerPage }) => {
  const payee = addressToScript(newArkadeAddress());
  await expectContractRefused(
    page,
    customerPage,
    // A contract that hangs together: its address is the one of its own parameters.
    async (contract) => {
      contract.params.merchantScript = payee;
      const operator = await getOperatorInfo({ url: OPERATOR_URL });
      contract.address = (await deriveContract(contract.params, operator)).address;
    },
    "merchantScript"
  );
});

test("an address that is not the contract's", async ({ page, customerPage }) => {
  const somebodyElse = newArkadeAddress();
  await expectContractRefused(
    page,
    customerPage,
    (contract) => {
      contract.address = somebodyElse;
    },
    "address"
  );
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
