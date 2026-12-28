// The wallet page's dialogs, on a page that shows the wallet (`openFromMenu(page, "Wallet")`).
import type { Locator, Page } from "@playwright/test";
import { invoiceSats } from "@/lib/lightning/guards";
import type { TestWallet } from "../scripts/lib/test-wallet";
import { createMerchant, openFromMenu } from "./account";
import { price, settles } from "./payment";
import { expect } from "./test";

export type WalletMethod = "Arkade" | "Lightning" | "Bitcoin network";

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

/** The balance on the wallet page. The dialogs say 0 sats until it is loaded. */
export const expectAvailable = (page: Page, sats: number) =>
  expect(page.getByText("Available balance").locator("..")).toContainText(
    `Available balance${price(sats)}`,
    settles
  );

/** A test wallet has `sats`, as `read` finds on the network: asked again every few seconds. */
export const expectBalance = (read: () => Promise<number>, sats: number) =>
  expect(async () => expect(await read()).toBe(sats)).toPass({ ...settles, intervals: [3_000] });

export const activity = (page: Page, title: string) =>
  page
    .getByRole("region", { name: "Activity" })
    .getByRole("listitem")
    .filter({ hasText: new RegExp(`^${title}`) });

/** A new merchant on the wallet page, which holds nothing. */
export async function openNewWallet(page: Page) {
  await createMerchant(page);
  await openFromMenu(page, "Wallet");
  await expectEmptyHistory(page);
  await expectAvailable(page, 0);
}

/** Before a deposit: the dialog waits for what is not in the history yet, and one still loading would hide it. */
export const expectEmptyHistory = (page: Page) =>
  expect(page.getByText("Nothing here yet")).toBeVisible();

export const expectDeposit = (dialog: Locator, sats: number, options = {}) =>
  expect(dialog.getByRole("status")).toContainText(`Deposit received${price(sats)}`, options);

/** A new merchant on the wallet page, with `sats` just received from `wallet`. */
export async function depositFrom(wallet: TestWallet, page: Page, sats: number) {
  await openNewWallet(page);
  const deposit = await openDeposit(page, "Arkade");
  await wallet.pay(await readDepositCode(deposit), sats);
  await expectDeposit(deposit, sats);
  await deposit.getByRole("button", { name: "Done" }).click();
  await expectAvailable(page, sats);
}

/** The amounts in a text of the page: the groups of `pattern`, "2,056" for one. */
export async function readSats(text: Locator, pattern: RegExp) {
  await expect(text).toContainText(pattern);
  const [, ...amounts] = pattern.exec(await text.innerText())!;
  return amounts.map((amount) => Number(amount.replaceAll(",", "")));
}

/**
 * On the wallet page: a Lightning deposit of `sats`, up to its invoice. The dialog stays open, waiting for
 * the money; `asks` is what the payer pays, the solver's fee included.
 */
export async function createLightningDeposit(page: Page, sats: number) {
  const dialog = await openDeposit(page, "Lightning");
  await dialog.getByLabel("Amount to deposit").fill(String(sats));
  await dialog.getByRole("button", { name: "Create invoice" }).click();
  await expect(dialog.getByRole("img", { name: "QR code of the Lightning invoice" })).toBeVisible();
  const bolt11 = (await dialog.getByTitle(/^lntbs/).getAttribute("title"))!;
  const [asks, fee] = await readSats(
    dialog.getByText(/^The invoice asks for/),
    /asks for ([\d,]+) sats, of which ([\d,]+) sats of Lightning fee/
  );
  expect(asks).toBe(sats + fee);
  expect(invoiceSats(bolt11)).toBe(asks);
  return { dialog, bolt11, asks };
}
