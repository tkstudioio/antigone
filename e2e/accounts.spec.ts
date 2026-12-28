// The accounts a browser keeps: signing in to them, removing one, and locking the unlocked key.
import type { Locator, Page } from "@playwright/test";
import {
  createAccount,
  createMerchant,
  expectDashboard,
  openFromMenu,
  PASSPHRASE,
  signOut,
  step,
  unlock,
} from "./account";
import { expect, test } from "./test";

test.use({ operatorOffline: true });

/** Types a passphrase on the sign-in page or in its dialog, and sends it. */
async function signIn(within: Page | Locator, passphrase: string) {
  await within.getByLabel("Passphrase", { exact: true }).fill(passphrase);
  await within.getByRole("button", { name: "Sign in", exact: true }).click();
}

test("a wrong passphrase does not sign in", async ({ page }) => {
  const username = await createAccount(page);
  await signOut(page);

  await signIn(page, "amber falcon ribbon meadow");
  await expect(page.getByText("Wrong passphrase")).toBeVisible();
  await expect(page).toHaveURL("/login");

  await signIn(page, PASSPHRASE);
  await expectDashboard(page, username);
});

test("several accounts share a device, and one is removed", async ({ page }) => {
  const first = await createAccount(page);
  await signOut(page);
  const second = await createAccount(page);
  await signOut(page);

  const signInAsFirst = page.getByRole("button", { name: `Sign in as ${first}` });
  const signInAsSecond = page.getByRole("button", { name: `Sign in as ${second}` });
  await expect(signInAsSecond).toBeVisible();
  await signInAsFirst.click();
  await signIn(page.getByRole("dialog", { name: `Sign in as ${first}` }), PASSPHRASE);
  await expectDashboard(page, first);
  await signOut(page);

  await page.getByRole("button", { name: `Remove ${second} from this device` }).click();
  await page.getByRole("button", { name: "Remove", exact: true }).click();

  // With one account left, its passphrase is asked on the page itself.
  const onlyFirstLeft = async () => {
    await expect(step(page, "Welcome back")).toBeVisible();
    await expect(page.getByText(first, { exact: true })).toBeVisible();
    await expect(page.getByLabel("Passphrase", { exact: true })).toBeVisible();
    await expect(page.getByText(second)).toHaveCount(0);
  };
  await onlyFirstLeft();
  await page.reload();
  await onlyFirstLeft();
});

test("locks after 15 minutes without activity", async ({ page, allowErrors }) => {
  // Before the first page, so that the app's timers are the clock's. Time still passes by itself.
  await page.clock.install();
  const username = await createMerchant(page);

  const dialog = page.getByRole("dialog", { name: `Unlock ${username}` });
  await expect(dialog).toBeHidden();
  // Nothing is signed after this: the server would refuse a time so far ahead of its own.
  await page.clock.fastForward("14:00");
  // Not locked yet: the dialog would cover the menu. Using it starts the 15 minutes again.
  await openFromMenu(page, "API keys");

  // The jump also runs the wallet's periodic pass, which the lock cuts short: the SDK logs that.
  allowErrors(/: Error: The wallet is locked/);
  await page.clock.fastForward("16:00");
  await expect(dialog).toBeVisible();

  await unlock(page, username);
});
