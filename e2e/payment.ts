// A payment through the pages: the merchant creates it, the customer pays it.
import type { Locator, Page } from "@playwright/test";
import { parseCheckoutKeys } from "@/lib/checkout-key";
import { codeFromHex, formatReceiptCode } from "@/lib/receipt-code";
import { receiptLink } from "@/lib/receipt-link";
import type { TestWallet } from "../scripts/lib/test-wallet";
import { createMerchant, fillSecret } from "./account";
import { expect } from "./test";

/** "25,000 sats", as the pages write it. */
export const price = (sats: number) => `${sats.toLocaleString("en-US")} sats`;

/** From the payments page to the link of a new payment, whose dialog stays open; returns the link. */
export async function createPaymentLink(page: Page, payment: { sats: number; reason: string }) {
  const dialog = await openNewPayment(page, /A fixed total/);
  await expect(dialog.getByRole("heading", { name: "How much?" })).toBeVisible();
  await dialog.getByLabel("Amount").fill(String(payment.sats));
  await dialog.getByRole("button", { name: "Continue" }).click();
  await expect(dialog.getByRole("heading", { name: "What is it for?" })).toBeVisible();
  await expect(dialog.getByText(price(payment.sats))).toBeVisible();
  await dialog.getByLabel("Payment reason").fill(payment.reason);
  return confirmPaymentLink(dialog, price(payment.sats));
}

/** `createPaymentLink` for a merchant who prices in euros: `amount` as it is typed, e.g. "50.00". */
export async function createEuroPaymentLink(
  page: Page,
  payment: { amount: string; reason: string }
) {
  const dialog = await openNewPayment(page, /A fixed total/);
  await expect(dialog.getByRole("heading", { name: "How much?" })).toBeVisible();
  await dialog.getByLabel("Amount").fill(payment.amount);
  await dialog.getByRole("button", { name: "Continue" }).click();
  await expect(dialog.getByRole("heading", { name: "What is it for?" })).toBeVisible();
  await dialog.getByLabel("Payment reason").fill(payment.reason);
  return confirmPaymentLink(dialog, `€${payment.amount}`);
}

export type Item = { name: string; quantity: number; price: number };

const totalOf = (items: Item[]) => items.reduce((sum, item) => sum + item.quantity * item.price, 0);

/** `createPaymentLink` for a list of items, with no title. */
export async function createItemsPayment(page: Page, items: Item[]) {
  const dialog = await openNewPayment(page, /A list of items/);
  for (const [i, item] of items.entries()) {
    if (i > 0) await dialog.getByRole("button", { name: "Add item" }).click();
    await dialog.getByLabel(`Item ${i + 1} name`).fill(item.name);
    await dialog.getByLabel(`Item ${i + 1} quantity`).fill(String(item.quantity));
    await dialog.getByLabel(`Item ${i + 1} price in sats`).fill(String(item.price));
  }
  await dialog.getByRole("button", { name: "Continue" }).click();
  await expect(dialog.getByRole("heading", { name: "What is it for?" })).toBeVisible();
  return confirmPaymentLink(dialog, price(totalOf(items)));
}

/** The lines of a payment, as the pay page and the payment's page list them. */
export async function expectItems(page: Page, items: Item[]) {
  for (const item of items) {
    const line = page.getByRole("listitem").filter({ hasText: item.name });
    if (item.quantity > 1) {
      await expect(line).toContainText(`${item.quantity} × ${price(item.price)}`);
    }
    await expect(line).toContainText(price(item.quantity * item.price));
  }
}

/** The new payment dialog, past its first question: one question at a time. */
async function openNewPayment(page: Page, kind: RegExp) {
  await page.getByRole("button", { name: "New payment" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: kind }).click();
  return dialog;
}

/** The last step of the dialog, which then shows the link of the payment; returns it. */
async function confirmPaymentLink(dialog: Locator, total: string) {
  await dialog.getByRole("button", { name: "Create payment link" }).click();

  // The dialog shows a link only if it is the one of the order typed here (its pin).
  await expect(dialog.getByRole("heading", { name: "Waiting for the customer…" })).toBeVisible();
  await expect(dialog.getByText(total, { exact: true })).toBeVisible();
  await expect(dialog.getByRole("img", { name: "QR code of the payment link" })).toBeVisible();
  const link = await dialog.getByLabel("Payment link").inputValue();
  expect(link).toMatch(
    /^http:\/\/localhost:\d+\/pay\/pay_[0-9a-f]{32}#c=[0-9a-f]{32}\.[0-9a-f]{32}$/
  );
  return link;
}

/** For `test.skip`: a test that pays needs sats from the faucet (docs/testing.md#test-sats). */
export { hasFaucetToken } from "../scripts/lib/faucet";

/** On the merchant's page of a payment, or in the dialog of a new one: cancels its link. */
export async function cancelLink(page: Page) {
  await page.getByRole("button", { name: "Cancel link" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Cancel link" }).click();
}

/** The limit of a test that pays. */
export const PAYING_TIMEOUT_MS = 180_000;

/** For what waits on the network and on the polls of both pages. */
export const settles = { timeout: 60_000 };

export const paymentIdOf = (link: string) => new URL(link).pathname.split("/").at(-1)!;

export const paymentQr = (page: Page) =>
  page.getByRole("img", { name: "QR code of the payment request" });

export const openInWallet = (page: Page) => page.getByRole("link", { name: "Open in wallet" });

/** The title of the payment's page or of the sale dialog, on the merchant's side. */
export const paymentStatus = (page: Page, title: string) =>
  page.getByRole("status").getByText(title, { exact: true });

/** The copy buttons of the payment request. */
export const copyButtons = (page: Page) =>
  ["Copy payment request", "Copy address"].map((name) => page.getByRole("button", { name }));

/** Only after the refusal is on the page: before it, nothing is there to pay either. */
export async function expectNothingToPay(page: Page) {
  await expect(page.getByRole("button", { name: /^Pay / })).toHaveCount(0);
  // Either QR: of the request or of the address alone.
  await expect(page.getByRole("img", { name: /^QR code of the payment/ })).toHaveCount(0);
  await expect(openInWallet(page)).toHaveCount(0);
  for (const button of copyButtons(page)) await expect(button).toHaveCount(0);
}

/** The gateway's answers at `url`, changed on their way to this browser. */
export async function lie<T>(page: Page, url: string, change: (answer: T) => void | Promise<void>) {
  await page.route(url, async (route) => {
    const response = await route.fetch();
    const answer = (await response.json()) as T;
    await change(answer);
    await route.fulfill({ response, json: answer });
  });
}

/** On the pay page, already open: starts the payment; returns the request it shows, and its address. */
export async function startPayment(customerPage: Page, sats: number) {
  await customerPage.getByRole("button", { name: `Pay ${price(sats)}` }).click();
  return shownRequest(customerPage, sats);
}

/** The request the pay page shows, which must ask for `sats`; returns it, and its address. */
export async function shownRequest(customerPage: Page, sats: number) {
  await expect(paymentQr(customerPage)).toBeVisible();
  // The request a wallet gets from the QR and the button, for the whole amount.
  const request = (await openInWallet(customerPage).getAttribute("href")) ?? "";
  const format = /^bitcoin:\?ark=(tark1\w+)&amount=([\d.]+)$/;
  expect(request).toMatch(format);
  const [, address, amount] = format.exec(request)!;
  expect(Math.round(Number(amount) * 1e8)).toBe(sats);
  return { request, address };
}

/** The receipt code this browser keeps for a payment it started, as the receipt prints it. */
export async function receiptCodeOf(customerPage: Page, paymentId: string) {
  const stored = await customerPage.evaluate(
    (key) => localStorage.getItem(key),
    `pay:${paymentId}`
  );
  const hex = parseCheckoutKeys(stored, paymentId).at(-1)?.code;
  const code = hex ? codeFromHex(hex) : null;
  // No assertion on what is stored: a failure would print it.
  if (!code) throw new Error("This browser keeps no receipt code of the payment");
  return formatReceiptCode(code);
}

/** On a pay page that asks for the receipt code. */
export async function openReceipt(page: Page, code: string) {
  await fillSecret(page.getByLabel("Receipt code"), code, "the receipt code");
  await page.getByRole("button", { name: "Open receipt" }).click();
}

/** Opens the receipt link, what the QR of the PDF holds. Through the page: a failed `goto` would print it. */
export async function openReceiptLink(page: Page, link: string, code: string) {
  await page.goto("about:blank");
  await page.evaluate((url) => location.assign(url), receiptLink(link, code));
  await page.waitForURL((url) => url.pathname === new URL(link).pathname);
  // The code does not stay in the address: what is left is the payment link.
  await expect.poll(() => page.evaluate(() => /[#&]r=/i.test(location.hash))).toBe(false);
  expect(page.url()).toBe(link);
}

/** The pay page of a payment just paid becomes the receipt by itself. */
export async function expectReceipt(customerPage: Page) {
  await expect(customerPage.getByRole("button", { name: "Save receipt" })).toBeVisible(settles);
  // Money that does not count, or not yet, also offers to save it, in a card of its own.
  await expect(customerPage.getByText("Keep your receipt", { exact: true })).toBeHidden(settles);
  await expect(paymentQr(customerPage)).toBeHidden();
}

/**
 * On the pay page, already open: starts the payment and pays, from `wallet`, the request it shows;
 * returns the address paid.
 */
export async function pay(customerPage: Page, wallet: TestWallet, sats: number) {
  const { address } = await startPayment(customerPage, sats);
  await wallet.pay(address, sats);
  await expectReceipt(customerPage);
  return address;
}

/** The money is in the wallet of the customer's receipt, as their browser reads it from the network. */
export async function expectRefundWallet(customerPage: Page, sats: string) {
  await expect(customerPage.getByText("Your refund", { exact: true })).toBeVisible(settles);
  const amount = customerPage.locator("p.text-3xl").filter({ hasText: new RegExp(`^${sats}$`) });
  await expect(amount).toBeVisible(settles);
}

/** The receipt says so, and the money is there. */
export async function expectRefunded(customerPage: Page, sats: string) {
  await expect(customerPage.getByRole("heading", { level: 1, name: "Refunded" })).toBeVisible(
    settles
  );
  await expect(customerPage.getByText(`${sats} is back with you`)).toBeVisible();
  await expect(customerPage.getByRole("button", { name: "Report a problem" })).toBeHidden();
  await expectRefundWallet(customerPage, sats);
}

/**
 * On the merchant's page of the payment: sends a whole coin back, from its button ("Refund extra" for an
 * extra payment); returns the dialog.
 */
export async function sendRefund(page: Page, button: "Refund…" | "Refund extra", sats: number) {
  await page.getByRole("button", { name: button }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "Refund the customer" })).toBeVisible();
  await dialog.getByRole("button", { name: `Refund ${price(sats)}` }).click();
  return dialog;
}

/** On the merchant's page of the payment: the whole of it goes back, with no one else to ask. */
export async function refundEverything(page: Page, sats: number) {
  const dialog = await sendRefund(page, "Refund…", sats);
  await expect(dialog.getByRole("heading", { name: "Refund sent" })).toBeVisible(settles);
  await dialog.getByRole("button", { name: "Done" }).click();
}

/** The sats of a partial refund: `back` to the customer, `kept` by the merchant. The fee is the rest. */
export type Split = { back: number; kept: number; fee: number };

/**
 * On the merchant's page of the payment: offers part of it back. `item` names the line of an
 * itemised payment the sats are for.
 */
export async function offerRefund(page: Page, { back, kept, fee }: Split, item?: string) {
  await page.getByRole("button", { name: "Refund…" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("radio", { name: item ? "Some items" : "Part of it" }).click();
  const field = item ? `Sats to refund of ${item}` : "Back to the customer";
  await dialog.getByLabel(field).fill(String(back));
  await dialog.getByRole("button", { name: "Review offer" }).click();
  await expect(dialog.getByRole("heading", { name: `Offer ${price(back)} back?` })).toBeVisible();
  for (const leg of [kept, back, fee]) {
    await expect(dialog.getByText(price(leg), { exact: true })).toBeVisible();
  }
  await dialog.getByRole("button", { name: "Offer refund" }).click();
  await expect(dialog.getByRole("heading", { name: "Refund offered" })).toBeVisible(settles);
  await dialog.getByRole("button", { name: "Done" }).click();
  // Only an offer: nothing moves until the customer accepts it.
  await expect(page.getByText("Refund offer sent")).toBeVisible();
}

/** On the customer's receipt, loaded before the offer: loads it again, up to the offer's card. */
export async function openRefundOffer(customerPage: Page, business: string, { kept }: Split) {
  // A receipt past its payment does not ask the gateway again by itself.
  await customerPage.reload();
  await expect(customerPage.getByText(`${business} offered you a refund`)).toBeVisible(settles);
  await expect(customerPage.getByText(price(kept), { exact: true })).toBeVisible(settles);
}

/** On the offer's card: accepts it, which settles the payment. */
export async function acceptRefund(customerPage: Page, business: string, { back, kept }: Split) {
  await customerPage.getByRole("button", { name: "Accept refund" }).click();
  const confirm = customerPage.getByRole("alertdialog");
  await expect(confirm).toContainText(
    `You get ${price(back)} back and ${business} gets ${price(kept)}.`
  );
  await confirm.getByRole("button", { name: "Accept refund" }).click();
}

/** A new merchant on the page of a payment of theirs, just paid; the customer is on its receipt. */
export async function createPaidPayment(
  page: Page,
  customerPage: Page,
  wallet: TestWallet,
  order: { sats: number; reason: string } | { items: Item[] }
) {
  const business = await createMerchant(page);
  const link =
    "items" in order
      ? await createItemsPayment(page, order.items)
      : await createPaymentLink(page, order);
  await customerPage.goto(link);
  const sats = "items" in order ? totalOf(order.items) : order.sats;
  const address = await pay(customerPage, wallet, sats);

  await openSoldPayment(page, link);
  return { business, link, address };
}

/** From the dialog of a new payment, once the merchant's browser found the money, to its page. */
export async function openSoldPayment(page: Page, link: string) {
  const sale = page.getByRole("dialog");
  await expect(sale.getByText("Paid", { exact: true })).toBeVisible(settles);
  await sale.getByRole("link", { name: "View payment" }).click();
  await expect(page).toHaveURL(`/payments/${paymentIdOf(link)}`);
  await expect(page.getByText("Verified", { exact: true })).toBeVisible();
}
