import type { Page } from "@playwright/test";
import { createMerchant, openFromMenu, step } from "./account";
import { createApiKey } from "./api";
import { createPaymentLink, paymentIdOf, price } from "./payment";
import { expect, test } from "./test";

test.use({ operatorOffline: true });

const PHONE = { width: 360, height: 740 };

/** Nothing on the page is wider than the screen. To be called once its content shows. */
async function expectFits(page: Page) {
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(width, `width of ${page.url()}`).toBeLessThanOrEqual(PHONE.width);
}

test("works on a small screen", async ({ page, customerPage }) => {
  // The account is made on a large screen: the sign-up pages are not what is tested here.
  await createMerchant(page);
  await page.setViewportSize(PHONE);
  await customerPage.setViewportSize(PHONE);

  const reason = "Table for two";
  const link = await createPaymentLink(page, { sats: 25_000, reason });
  await page.getByRole("dialog").getByRole("button", { name: "Done" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();

  await openFromMenu(page, "Settings");
  await expect(page.getByRole("button", { name: "Save changes" })).toBeVisible();
  await expectFits(page);

  await openFromMenu(page, "Webhooks");
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeVisible();
  await expect(page.getByText("No webhook events yet")).toBeVisible();
  await expectFits(page);

  await createApiKey(page, "Shop server");
  const keys = page.getByRole("table", { name: "API keys" });
  await expect(keys.getByRole("row", { name: /Shop server/ })).toBeVisible();
  await expectFits(page);

  await openFromMenu(page, "Payments");
  const row = page.getByRole("link", { name: reason });
  await expect(row).toBeVisible();
  await expectFits(page);

  await row.click();
  await expect(page).toHaveURL(`/payments/${paymentIdOf(link)}`);
  await expect(step(page, reason)).toBeVisible();
  await expect(page.getByRole("button", { name: "Cancel link" })).toBeVisible();
  await expectFits(page);

  await customerPage.goto(link);
  await expect(customerPage.getByRole("button", { name: `Pay ${price(25_000)}` })).toBeVisible();
  await expectFits(customerPage);
});
