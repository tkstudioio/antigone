// What the gateway's owner changes: the fee of new payments, and who may take them.
import type { Page } from "@playwright/test";
import { verifySignedAction } from "@/lib/auth/verify-signed-action";
import { FEE_SETTINGS_PATH } from "@/lib/fee-address";
import { createMerchant, openFromMenu } from "./account";
import { adminKey, signInAsAdmin } from "./admin";
import { asAdmin } from "./admin-session";
import { createApiKey, createPaymentByApi } from "./api";
import { FEE_BPS, saveFeeSettings } from "./fee-settings";
import { price } from "./payment";
import { APP_URL } from "./ports";
import { expect, test } from "./test";

test.use({ operatorOffline: true });
// The fee is the whole gateway's: one test of this file at a time.
test.describe.configure({ mode: "serial" });

/** Puts back, after a test, what it changes for others; also when it failed. */
let putBack: (() => Promise<unknown>) | null = null;
test.afterEach(async () => {
  const undo = putBack;
  putBack = null;
  await undo?.();
});

/** Not through the page, which may be what failed; the other tests count on this fee. */
async function restoreFee() {
  const key = adminKey();
  const { feeAddressAction } = await saveFeeSettings(key);
  const signed = verifySignedAction(feeAddressAction, {
    pubkey: key.pubkey,
    audience: APP_URL,
    method: "PUT",
    path: FEE_SETTINGS_PATH,
  });
  expect(signed).toMatchObject({ ok: true, body: { feeBps: FEE_BPS } });
}

const ORDER = { amount: 2_000, description: "Two coffees to go" };

/** A new merchant in a browser of their own, with an API key. */
async function newApiMerchant(page: Page) {
  const name = await createMerchant(page);
  const secret = await createApiKey(page, "Shop server");
  return { name, secret };
}

test("changes the fee", async ({ page, openBrowser }) => {
  const { secret } = await newApiMerchant(await openBrowser());
  await signInAsAdmin(page);
  await openFromMenu(page, "Settings", "Gateway settings");
  const fee = page.getByLabel("Fee", { exact: true });
  const save = page.getByRole("button", { name: "Save", exact: true });
  await expect(fee).toHaveValue("1");

  // From the first Save on: were 11% accepted, the other tests would pay it.
  putBack = restoreFee;
  await fee.fill("11");
  await save.click();
  await expect(page.getByText("The fee is at most 10%")).toBeVisible();

  await fee.fill("2.5");
  await save.click();
  await expect(page.getByText("Fee settings saved")).toBeVisible();

  const payment = await createPaymentByApi(secret, { ...ORDER, amount: 100_000 });
  expect(payment.status).toBe(201);
  expect(payment.data.fee).toBe(2_500);
});

test("suspends a merchant and restores it", async ({
  page,
  openBrowser,
  customerPage,
  allowErrors,
}) => {
  const { name, secret } = await newApiMerchant(await openBrowser());
  const made = await createPaymentByApi(secret, ORDER);
  expect(made.status).toBe(201);
  await signInAsAdmin(page);
  await openFromMenu(page, "Merchants");
  await page.getByLabel("Search merchants").fill(name);
  const rows = page.getByRole("table", { name: "Merchants" }).getByRole("row");
  // The search replaces the table a moment later, and would close a dialog opened before. So wait for it: in
  // the address first, as with a single merchant the whole list has two rows too (the header is one).
  await expect(page).toHaveURL(/search=/);
  await expect(rows).toHaveCount(2);
  const row = rows.filter({ hasText: name });
  const dialog = page.getByRole("alertdialog");

  const path = `/api/admin/merchants/${made.data.merchantPubkey}/suspend`;
  putBack = () => asAdmin(adminKey(), ({ signed }) => signed("POST", path, { suspended: false }));
  await row.getByRole("button", { name: "Suspend", exact: true }).click();
  await dialog.getByRole("button", { name: "Suspend merchant" }).click();
  await expect(row.getByRole("cell", { name: "Suspended", exact: true })).toBeVisible();

  const refused = await createPaymentByApi(secret, ORDER);
  expect(refused.status).toBe(403);

  await customerPage.goto(made.data.checkoutUrl);
  const payButton = customerPage.getByRole("button", { name: `Pay ${price(ORDER.amount)}` });
  await expect(payButton).toBeVisible();
  // The browser logs the refused registration.
  allowErrors(/status of 409/, /\/api\/pay\/pay_\w+\/contract$/);
  await payButton.click();
  await expect(customerPage.getByText("This payment link is no longer valid")).toBeVisible();

  await row.getByRole("button", { name: "Restore", exact: true }).click();
  await dialog.getByRole("button", { name: "Restore merchant" }).click();
  await expect(row.getByRole("cell", { name: "Active", exact: true })).toBeVisible();

  const taken = await createPaymentByApi(secret, ORDER);
  expect(taken.status).toBe(201);
});
