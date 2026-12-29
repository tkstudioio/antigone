// A payment priced in euros, in the browser: the sats it is paid in, a price oracle that does not answer,
// a gateway that lies about the rate, and the receipt in either unit. The rates are the stand-in's
// (oracle.ts). Only this file may depend on the rate or take the oracle down: that is the whole app's.
import type { Page } from "@playwright/test";

import { satsForPrice } from "@/lib/rate/rate";
import { createMerchant } from "./account";
import { sql } from "./database";
import { ORACLE_PRICES } from "./oracle";
import {
  acceptRefund,
  createEuroPaymentLink,
  createPaymentLink,
  expectNothingToPay,
  expectReceipt,
  expectRefunded,
  hasFaucetToken,
  lie,
  openRefundOffer,
  openSoldPayment,
  paymentIdOf,
  paymentQr,
  PAYING_TIMEOUT_MS,
  settles,
  shownRequest,
} from "./payment";
import { OPERATOR_URL, ORACLE_URL } from "./ports";
import { expect, test } from "./test";

const PRICE = { currency: "EUR" as const, value: 5_000 };
const ORDER = { amount: "50.00", reason: "Haircut and beard" };
/** What €50.00 is at the stand-in's prices: 2,007 sats. */
const SATS = satsForPrice(PRICE, {
  btcUsd: ORACLE_PRICES["BTC/USD"],
  eurUsd: ORACLE_PRICES["EUR/USD"],
  fixedAt: 0,
});
const IN_SATS = `${SATS.toLocaleString("en-US")} sats`;

// One after the other: one of them takes the oracle down.
test.describe.configure({ mode: "default" });

// And no quote of this test's left for the next one.
test.afterEach(async () => {
  await setOracle("up");
  await forgetQuotes();
});

async function setOracle(state: "up" | "down") {
  await fetch(`${ORACLE_URL}/${state}`, { method: "POST" });
}

/**
 * The gateway keeps each quote and uses it for 60 s whatever the oracle does, and reads at most once every
 * 10 s: without its rows the next read is the oracle's answer of that moment.
 */
const forgetQuotes = () => sql("delete from oracle_quote");

/** A line of the printed order: "TOTAL", "In bitcoin"… */
const printed = (page: Page, label: string) =>
  page
    .locator("dl > div")
    .filter({ has: page.locator("dt", { hasText: new RegExp(`^${label}$`) }) })
    .locator("dd");

const payButton = (page: Page) => page.getByRole("button", { name: "Pay €50.00", exact: true });

/** No coin at any address: the page looks before it asks for money, and there is no operator here. */
const noCoins = (page: Page) =>
  page.route(`${OPERATOR_URL}/v1/indexer/vtxos?*`, (route) =>
    route.fulfill({ json: { vtxos: [] }, headers: { "access-control-allow-origin": "*" } })
  );

/** A new merchant who prices in euros, and a payment of €50.00; returns its link. */
async function newEuroLink(page: Page) {
  await createMerchant(page, "Euro (€)");
  return createEuroPaymentLink(page, ORDER);
}

test.describe("unpaid", () => {
  test.use({ operatorOffline: true });

  test("a customer sees the price, about what it is in bitcoin, and after Pay the exact sats", async ({
    page,
    customerPage,
  }) => {
    const link = await newEuroLink(page);
    await noCoins(customerPage);
    await customerPage.goto(link);

    await expect(printed(customerPage, "TOTAL")).toHaveText("€50.00");
    // To three figures, so that it does not read as the sum to send.
    await expect(customerPage.getByText("About 2,010 sats", { exact: true })).toBeVisible();

    await payButton(customerPage).click();
    // The QR's request and the button's: the exact sats.
    await shownRequest(customerPage, SATS);
    await expect(printed(customerPage, "TOTAL")).toHaveText("€50.00");
    await expect(printed(customerPage, "In bitcoin")).toHaveText(IN_SATS);
  });

  test("with no exchange rate nothing is asked for, until the customer tries again", async ({
    page,
    customerPage,
    allowErrors,
  }) => {
    const link = await newEuroLink(page);
    await noCoins(customerPage);
    allowErrors(/status of 503/, /\/api\/pay\/pay_\w+\/contract$/);

    await setOracle("down");
    await forgetQuotes();
    // The page asks for today's rate as it opens: after its answer, no read is under way to join.
    const rates = customerPage.waitForResponse(
      (response) => new URL(response.url()).pathname === "/api/public/rates"
    );
    await customerPage.goto(link);
    await rates;
    await payButton(customerPage).click();

    await expect(customerPage.getByText("We couldn't start the payment")).toBeVisible();
    await expect(customerPage.getByText("The exchange rate is not available")).toBeVisible();
    await expectNothingToPay(customerPage);

    await setOracle("up");
    await forgetQuotes();
    // The gateway remembers for 1.5 s that it had no rate, and nothing on the page says when that ends.
    await customerPage.waitForTimeout(2_000);
    await customerPage.getByRole("button", { name: "Try again" }).click();
    await shownRequest(customerPage, SATS);
  });

  test("a gateway that alters the rate gets no payment", async ({ page, customerPage }) => {
    const link = await newEuroLink(page);
    const view = `**/api/pay/${paymentIdOf(link)}`;
    await noCoins(customerPage);
    // One digit of the price the oracle signed.
    await lie<{ rate?: { quotes: { price: string }[] } | null }>(customerPage, view, (answer) => {
      const quote = answer.rate?.quotes[0];
      if (quote) quote.price = (quote.price.startsWith("1") ? "2" : "1") + quote.price.slice(1);
    });
    await customerPage.goto(link);
    await payButton(customerPage).click();

    await expect(
      customerPage.getByText("Don't pay — this payment didn't pass our safety check")
    ).toBeVisible();
    await customerPage.getByRole("button", { name: "Technical details" }).click();
    await expect(customerPage.getByRole("listitem")).toHaveText([
      "The exchange rate could not be verified",
    ]);
    await expectNothingToPay(customerPage);

    // The alteration alone was refused.
    await customerPage.unroute(view);
    await customerPage.reload();
    await shownRequest(customerPage, SATS);
  });

  /**
   * The receipt of a payment nobody paid: the gateway is made to say "released", which shows it, with the
   * contract this browser verified. No money is involved; the paid test below does the real one.
   */
  async function showReceipt(customerPage: Page, link: string, pay: () => Promise<unknown>) {
    await noCoins(customerPage);
    let released = false;
    await lie<{ status?: string }>(customerPage, `**/api/pay/${paymentIdOf(link)}`, (answer) => {
      if (released) answer.status = "released";
    });
    await customerPage.goto(link);
    await pay();
    await expect(paymentQr(customerPage)).toBeVisible();
    released = true;
    await customerPage.reload();
    await expect(customerPage.getByRole("heading", { level: 1, name: "Completed" })).toBeVisible();
  }

  const unitSwitch = (page: Page) => page.getByRole("radiogroup", { name: "Show amounts in" });

  test("the receipt of a payment in euros switches to sats and back", async ({
    page,
    customerPage,
  }) => {
    const link = await newEuroLink(page);
    await showReceipt(customerPage, link, () => payButton(customerPage).click());

    await expect(printed(customerPage, "TOTAL")).toHaveText("€50.00");
    await expect(printed(customerPage, "In bitcoin")).toHaveText(IN_SATS);
    await expect(printed(customerPage, "Exchange rate")).toHaveText("1 BTC = €2,491,818.18");

    await unitSwitch(customerPage).getByRole("radio", { name: "sats" }).click();
    await expect(printed(customerPage, "TOTAL")).toHaveText(IN_SATS);
    await expect(printed(customerPage, "Price")).toHaveText("€50.00");

    await unitSwitch(customerPage).getByRole("radio", { name: "€" }).click();
    await expect(printed(customerPage, "TOTAL")).toHaveText("€50.00");
  });

  test("the receipt of a payment in sats has no switch", async ({ page, customerPage }) => {
    await createMerchant(page);
    const link = await createPaymentLink(page, { sats: 2_000, reason: ORDER.reason });
    await showReceipt(customerPage, link, () =>
      customerPage.getByRole("button", { name: "Pay 2,000 sats" }).click()
    );

    await expect(printed(customerPage, "TOTAL")).toHaveText("2,000 sats");
    await expect(unitSwitch(customerPage)).toHaveCount(0);
    await expect(customerPage.getByText("€")).toHaveCount(0);
  });
});

test.describe("paid", () => {
  // Real test sats, as in pay-payment.spec.ts: 2,007 a run.
  test.use({ mutinynet: true });
  test.skip(!hasFaucetToken(), "needs test sats: run `pnpm faucet login` once");

  // €20.00 of €50.00 back, at the payment's rate; the merchant keeps the rest after the 330 sats fee.
  const SPLIT = { back: 803, kept: 874, fee: 330 };

  test("a payment in euros is paid, and €20.00 of it goes back", async ({
    page,
    customerPage,
    wallet,
  }) => {
    test.setTimeout(PAYING_TIMEOUT_MS);
    const business = await createMerchant(page, "Euro (€)");
    const link = await createEuroPaymentLink(page, ORDER);
    await customerPage.goto(link);
    await payButton(customerPage).click();
    const { address } = await shownRequest(customerPage, SATS);
    await wallet.pay(address, SATS);
    await expectReceipt(customerPage);

    await expect(printed(customerPage, "TOTAL")).toHaveText("€50.00");
    const unit = customerPage.getByRole("radiogroup", { name: "Show amounts in" });
    await unit.getByRole("radio", { name: "sats" }).click();
    await expect(printed(customerPage, "TOTAL")).toHaveText(IN_SATS);
    await unit.getByRole("radio", { name: "€" }).click();
    await expect(printed(customerPage, "TOTAL")).toHaveText("€50.00");

    await openSoldPayment(page, link);
    await page.getByRole("button", { name: "Refund…" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("radio", { name: "Part of it" }).click();
    await dialog.getByLabel("Back to the customer").fill("20.00");
    await dialog.getByRole("button", { name: "Review offer" }).click();
    await expect(
      dialog.getByRole("heading", { name: "Offer 803 sats (€20.00) back?" })
    ).toBeVisible();
    for (const leg of ["874 sats (€21.77)", "803 sats (€20.00)", "330 sats (€8.22)"]) {
      await expect(dialog.getByText(leg, { exact: true })).toBeVisible();
    }
    await dialog.getByRole("button", { name: "Offer refund" }).click();
    await expect(dialog.getByRole("heading", { name: "Refund offered" })).toBeVisible(settles);
    await dialog.getByRole("button", { name: "Done" }).click();
    await expect(page.getByText("Refund offer sent")).toBeVisible();

    await openRefundOffer(customerPage, business, SPLIT);
    await acceptRefund(customerPage, business, SPLIT);
    await expectRefunded(customerPage, "803 sats");

    await expect(page.getByText("Partially refunded", { exact: true }).first()).toBeVisible(
      settles
    );
    await expect(page.getByText(/^803 sats went back to the customer/)).toBeVisible();
  });
});
