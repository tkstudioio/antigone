// Not a test of the app: retakes the dashboard's screens in public/landing, for the public site
// (docs/testing.md#captures). `CAPTURE=1 pnpm test:e2e captures`, then look at the three files.
import type { Locator, Page } from "@playwright/test";
import { chooseUsername, setPassphrase, step } from "./account";
import {
  createPaymentLink,
  hasFaucetToken,
  openSoldPayment,
  pay,
  paymentIdOf,
  settles,
} from "./payment";
import { expect, test } from "./test";

test.use({
  mutinynet: true,
  viewport: { width: 1280, height: 800 },
  deviceScaleFactor: 2,
  colorScheme: "light",
});
test.skip(!process.env.CAPTURE, "only to retake the captures: CAPTURE=1");
test.skip(!hasFaucetToken(), "needs test sats: run `pnpm faucet login` once");

const BUSINESS = "Caffè Aurora";

const file = (name: string) => `public/landing/dashboard-${name}.png`;

/** The dialog down to `last`, and `margin` pixels under it. */
async function captureDialog(
  page: Page,
  dialog: Locator,
  last: Locator,
  { path, margin }: { path: string; margin: number }
) {
  await page.mouse.move(0, 0);
  await expect(dialog).toBeVisible();
  // Its opening animation.
  await page.waitForTimeout(500);
  const outer = (await dialog.boundingBox())!;
  const inner = (await last.boundingBox())!;
  const height = inner.y + inner.height + margin - outer.y;
  await page.screenshot({
    path,
    clip: { ...outer, height: Math.min(height, outer.height) },
    animations: "disabled",
  });
}

test("the dashboard's screens for the public site", async ({ page, customerPage, wallet }) => {
  test.setTimeout(280_000);
  await page.addInitScript(() => localStorage.setItem("theme", "light"));

  await chooseUsername(page, "aurora");
  await page.getByRole("button", { name: "Skip for now" }).click();
  await setPassphrase(page, "aurora");
  await page.getByRole("textbox").first().fill(BUSINESS);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Finish setup" }).click();
  await page.getByRole("button", { name: "Go to payments" }).click();
  await expect(step(page, "Payments")).toBeVisible();

  const dialog = page.getByRole("dialog");
  const payments = () => page.getByRole("link", { name: "Payments", exact: true }).first().click();

  // One given back, one paid and on hold, then three the customer has not opened.
  const refunded = await createPaymentLink(page, { sats: 1_800, reason: "Gift box, small" });
  await customerPage.goto(refunded);
  await pay(customerPage, wallet, 1_800);
  await openSoldPayment(page, refunded);
  await page.getByRole("button", { name: "Refund…" }).click();
  await dialog.getByRole("button", { name: "Refund 1,800 sats" }).click();
  await expect(dialog.getByRole("heading", { name: "Refund sent" })).toBeVisible(settles);
  await dialog.getByRole("button", { name: "Done" }).click();
  await payments();

  const paid = await createPaymentLink(page, { sats: 2_400, reason: "Coffee beans 250 g" });
  await customerPage.goto(paid);
  await pay(customerPage, wallet, 2_400);
  // Not `openSoldPayment`: React keeps the first payment's page, hidden, so its texts are there twice.
  await expect(dialog.getByText("Paid", { exact: true })).toBeVisible(settles);
  await dialog.getByRole("link", { name: "View payment" }).click();
  await expect(page).toHaveURL(`/payments/${paymentIdOf(paid)}`);
  await page.getByRole("button", { name: "Refund…" }).click();
  await dialog.getByRole("radio", { name: "Part of it" }).click();
  await dialog.getByLabel("Back to the customer").fill("800");
  await captureDialog(page, dialog, dialog.getByRole("button", { name: "Review offer" }), {
    path: file("refund"),
    margin: 24,
  });
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await payments();

  for (const payment of [
    { sats: 36_000, reason: "Barista course, one seat" },
    { sats: 12_500, reason: "Catering deposit" },
    { sats: 6_100, reason: "Breakfast for two" },
  ]) {
    await createPaymentLink(page, payment);
    if (payment.sats === 6_100) {
      // The link under the QR code is a localhost address here: the shot ends above it.
      const box = dialog.getByRole("img", { name: "QR code of the payment link" });
      await captureDialog(page, dialog, box.locator("xpath=../.."), {
        path: file("link"),
        margin: 14,
      });
    }
    await dialog.getByRole("button", { name: "Done" }).click();
    await expect(dialog).toBeHidden();
  }

  const table = page.getByRole("table", { name: "Payments" });
  await expect(table.getByRole("row")).toHaveCount(6);
  await page.mouse.move(0, 0);
  await page.screenshot({ path: file("payments"), animations: "disabled" });
});
