import { createMerchant, openFromMenu } from "./account";
import { newArkadeAddress, OPERATOR_INFO } from "./operator";
import { hasFaucetToken } from "./payment";
import { expect, test } from "./test";
import { depositCode, openDeposit, openWithdraw, readDepositCode } from "./wallet";

// The wallet starts only with the real operator; no sats move.
test.use({ mutinynet: true });
test.skip(!hasFaucetToken(), "needs mutinynet, run like the tests that pay");

test("shows where to deposit and checks where a withdrawal goes", async ({ page }) => {
  await createMerchant(page);
  const settings = await (await page.request.get("/api/merchant/settings")).json();
  const payout: string = settings.merchant.payoutAddress;
  await openFromMenu(page, "Wallet");

  const deposit = await openDeposit(page, "Arkade");
  const address = await readDepositCode(deposit);
  expect(address).toMatch(/^tark1\w+$/);
  expect(address).toBe(payout);

  await deposit.getByRole("button", { name: "Back" }).click();
  await deposit.getByRole("button", { name: /^Bitcoin network/ }).click();
  expect(await readDepositCode(deposit)).toMatch(/^tb1\w+$/);

  await deposit.getByRole("button", { name: "Back" }).click();
  await deposit.getByRole("button", { name: /^Arkade/ }).click();
  await deposit.getByRole("button", { name: "Set an amount" }).click();
  await deposit.getByLabel("Amount").fill("5000");
  await expect(depositCode(deposit)).toHaveAttribute(
    "title",
    `bitcoin:?ark=${address}&amount=0.00005`
  );
  await page.keyboard.press("Escape");
  await expect(deposit).toBeHidden();

  const withdraw = await openWithdraw(page, "Arkade");
  const destination = withdraw.getByLabel("Arkade address", { exact: true });
  const next = withdraw.getByRole("button", { name: "Continue" });

  await destination.fill("hello");
  await expect(withdraw.getByText("That is not an Arkade address.")).toBeVisible();
  await expect(next).toBeDisabled();

  await destination.fill(address);
  await expect(withdraw.getByText("This is your own address:")).toBeVisible();
  await expect(next).toBeDisabled();

  await destination.fill(OPERATOR_INFO.forfeitAddress);
  await expect(
    withdraw.getByRole("button", { name: "Withdraw with Bitcoin network" })
  ).toBeVisible();
  await expect(next).toBeDisabled();

  await destination.fill(newArkadeAddress());
  await next.click();
  await withdraw.getByLabel("Amount").fill("1");
  await expect(withdraw.getByText("You have 0 sats available.")).toBeVisible();
  await expect(next).toBeDisabled();
});
