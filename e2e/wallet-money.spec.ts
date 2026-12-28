import { randomBytes } from "node:crypto";
import type { Page } from "@playwright/test";
import { openTestWallet, type TestWallet } from "../scripts/lib/test-wallet";
import { createMerchant, openFromMenu } from "./account";
import { newArkadeAddress } from "./operator";
import { hasFaucetToken, PAYING_TIMEOUT_MS, price } from "./payment";
import { expect, test } from "./test";
import {
  expectAvailable,
  expectBalance,
  openDeposit,
  openWithdraw,
  readDepositCode,
  type WalletMethod,
} from "./wallet";

const DEPOSIT = 5_000;
const WITHDRAWAL = 2_000;

test.use({ mutinynet: true });
test.skip(!hasFaucetToken(), "needs test sats: run `pnpm faucet login` once");

const activity = (page: Page, title: string) =>
  page
    .getByRole("region", { name: "Activity" })
    .getByRole("listitem")
    .filter({ hasText: new RegExp(`^${title}`) });

/** A new merchant on the wallet page, with `DEPOSIT` just received from `wallet`. */
async function depositFrom(wallet: TestWallet, page: Page) {
  await createMerchant(page);
  await openFromMenu(page, "Wallet");
  // The dialog waits for what is not in the history yet: a history still loading would hide it.
  await expect(page.getByText("Nothing here yet")).toBeVisible();
  await expectAvailable(page, 0);

  const deposit = await openDeposit(page, "Arkade");
  await wallet.pay(await readDepositCode(deposit), DEPOSIT);
  await expect(deposit.getByRole("status")).toContainText(`Deposit received${price(DEPOSIT)}`);
  await deposit.getByRole("button", { name: "Done" }).click();
  await expectAvailable(page, DEPOSIT);
}

/** Up to the amount; `chip` is what the dialog takes the address for. */
async function chooseDestination(page: Page, method: WalletMethod, address: string, chip: string) {
  const dialog = await openWithdraw(page, method);
  await dialog.getByLabel(/^(Arkade|Bitcoin) address$/).fill(address);
  await expect(dialog.getByText(chip, { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Continue" }).click();
  return dialog;
}

/** Withdraws `WITHDRAWAL` up to the click that sends it. */
async function withdraw(page: Page, method: WalletMethod, address: string, chip: string) {
  const dialog = await chooseDestination(page, method, address, chip);
  await dialog.getByLabel("Amount").fill(String(WITHDRAWAL));
  await dialog.getByRole("button", { name: "Continue" }).click();
  // The review: the whole address, to compare.
  await expect(dialog.getByText(address, { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: `Withdraw ${price(WITHDRAWAL)}` }).click();
  return dialog;
}

test("a merchant deposits and withdraws", async ({ page, wallet }) => {
  test.setTimeout(PAYING_TIMEOUT_MS);
  await depositFrom(wallet, page);
  const before = await wallet.balance();

  const dialog = await withdraw(page, "Arkade", wallet.address, "External wallet");
  await expect(dialog.getByRole("status")).toContainText(
    `Withdrawal sent${price(WITHDRAWAL)}To an external wallet`
  );
  await dialog.getByRole("button", { name: "Done" }).click();

  await expectBalance(wallet.balance, before + WITHDRAWAL);
  const left = DEPOSIT - WITHDRAWAL;
  await expectAvailable(page, left);
  await expect(activity(page, "Received")).toContainText(`+${price(DEPOSIT)}`);
  await expect(activity(page, "Sent to external wallet")).toContainText(`−${price(WITHDRAWAL)}`);
  // The chart ends on today's balance.
  await expect(page.getByRole("slider", { name: "Balance over time" })).toHaveAttribute(
    "aria-valuetext",
    new RegExp(`^${price(left)}, `)
  );

  const next = await chooseDestination(page, "Arkade", newArkadeAddress(), "External wallet");
  await next.getByRole("button", { name: "Max" }).click();
  await expect(next.getByLabel("Amount")).toHaveValue(String(left));
});

test("a merchant withdraws to the Bitcoin network", async ({ page, wallet }) => {
  test.setTimeout(PAYING_TIMEOUT_MS + 120_000);
  await depositFrom(wallet, page);
  const receiver = await openTestWallet(randomBytes(32).toString("hex"));
  try {
    const chip = "Bitcoin address (on-chain) · arrives after confirmation";
    const dialog = await withdraw(page, "Bitcoin network", receiver.boardingAddress, chip);
    // It leaves with the operator's next batch.
    await expect(dialog.getByRole("status")).toContainText(
      `Withdrawal on its way${price(WITHDRAWAL)}To a Bitcoin address`,
      { timeout: 120_000 }
    );
    await dialog.getByRole("button", { name: "Done" }).click();

    await expectBalance(receiver.totalBalance, WITHDRAWAL);
  } finally {
    await receiver.close();
  }

  // The operator may charge for the batch, at most 0.2% of what enters it (docs/contract/spike-findings.md).
  const row = activity(page, "Sent to a Bitcoin address");
  await expect(row).toContainText(/−2,0\d\d sats/);
  const spent = Number(/−([\d,]+) sats/.exec(await row.innerText())![1].replace(",", ""));
  expect(spent).toBeLessThanOrEqual(WITHDRAWAL + DEPOSIT * 0.002);
  await expectAvailable(page, DEPOSIT - spent);
});
