import { createMerchant, openFromMenu } from "./account";
import {
  createPaymentLink,
  hasFaucetToken,
  openSoldPayment,
  pay,
  paymentIdOf,
  PAYING_TIMEOUT_MS,
} from "./payment";
import { expectSaved, save } from "./settings";
import { expect, test } from "./test";

// Real test sats, from the faucet (docs/testing.md#test-sats).
const SATS = 2_000;
const REASON = "Haircut and beard";
const THANKS = "https://shop.example/thanks";

test.use({ mutinynet: true });
test.skip(!hasFaucetToken(), "needs test sats: run `pnpm faucet login` once");

test("a customer without an account pays a merchant's payment", async ({
  page,
  customerPage,
  wallet,
}) => {
  test.setTimeout(PAYING_TIMEOUT_MS);
  const business = await createMerchant(page);
  await openFromMenu(page, "Settings");
  await page.getByLabel("After a payment").fill(THANKS);
  await save(page);
  await expectSaved(page);
  await openFromMenu(page, "Payments");
  const link = await createPaymentLink(page, { sats: SATS, reason: REASON });

  // The customer is signed in to nothing.
  await customerPage.goto(link);
  const session = await customerPage.request.get("/api/auth/session");
  expect(await session.json()).toEqual({});
  await expect(customerPage.getByText(business)).toBeVisible();
  await expect(customerPage.getByText(REASON)).toBeVisible();
  await pay(customerPage, wallet, SATS);

  await expect(customerPage.getByRole("button", { name: "Report a problem" })).toBeVisible();
  await expect(customerPage.getByRole("link", { name: `Return to ${business}` })).toHaveAttribute(
    "href",
    `${THANKS}?payment_id=${paymentIdOf(link)}`
  );
  const receipt = customerPage.getByRole("button", { name: "Download receipt" });
  const download = customerPage.waitForEvent("download");
  await receipt.click();
  expect((await download).suggestedFilename()).toMatch(/^antigone-receipt-pay_[0-9a-f]{32}\.pdf$/);

  // This browser keeps it: the same receipt after a reload.
  await customerPage.reload();
  await expect(receipt).toBeVisible();
  await expect(customerPage.getByText(REASON)).toBeVisible();

  // The merchant's browser finds the money on the network too, not only the gateway's word.
  await openSoldPayment(page, link);
  // The rest is the service fee: 1%, but never less than 330 sats.
  await expect(
    page.getByText(/^1,670 sats reach your wallet on .+, automatically\.$/)
  ).toBeVisible();
});
