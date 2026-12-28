// The wallet page's dialogs, on a page that shows the wallet (`openFromMenu(page, "Wallet")`).
import type { Locator, Page } from "@playwright/test";
import { expect } from "./test";

export type WalletMethod = "Arkade" | "Bitcoin network";

/** The dialog behind a button of the wallet page, past its first question. */
async function openWalletDialog(page: Page, button: string, method: WalletMethod) {
  await page.getByRole("button", { name: button, exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: new RegExp(`^${method}`) }).click();
  return dialog;
}

export const openDeposit = (page: Page, method: WalletMethod) =>
  openWalletDialog(page, "Deposit", method);

export const openWithdraw = (page: Page, method: WalletMethod) =>
  openWalletDialog(page, "Withdraw", method);

/** What the code of the Deposit dialog holds: the title of the shortened text under it. */
export const depositCode = (dialog: Locator) => dialog.getByTitle(/^(bitcoin:|tark1|tb1)/);

export async function readDepositCode(dialog: Locator) {
  await expect(depositCode(dialog)).toBeVisible();
  return (await depositCode(dialog).getAttribute("title"))!;
}
