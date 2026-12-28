import type { Page } from "@playwright/test";
import {
  chooseUsername,
  expectDashboard,
  newUsername,
  PASSPHRASE,
  setPassphrase,
  step,
} from "./account";
import { expect, test } from "./test";

// The dashboard starts the wallet, which finds no working operator.
test.use({ operatorOffline: true });

async function signOutAndIn(page: Page, username: string) {
  await page.getByRole("button", { name: "Account menu" }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();

  await expect(page).toHaveURL("/login");
  await expect(step(page, "Welcome back")).toBeVisible();
  await expect(page.getByText(username, { exact: true })).toBeVisible();
  // Really signed out: the dashboard sends back here.
  await page.goto("/dashboard");
  await expect(page).toHaveURL("/login");

  await page.getByLabel("Passphrase", { exact: true }).fill(PASSPHRASE);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expectDashboard(page, username);
}

test("creates an account, confirming the seed phrase, and signs in with it", async ({ page }) => {
  const username = newUsername();
  const words = await chooseUsername(page, username);

  // Three of the twelve words are asked for, at random positions.
  const inputs = page.getByRole("textbox", { name: /Word #\d+$/ });
  await expect(inputs).toHaveCount(3);
  let asked = 0;
  for (const [i, word] of words.entries()) {
    const input = page.getByRole("textbox", { name: new RegExp(`Word #${i + 1}$`) });
    if ((await input.count()) === 0) continue;
    await input.fill(word);
    asked++;
  }
  expect(asked).toBe(3);
  await page.getByRole("button", { name: "Continue" }).click();

  await setPassphrase(page, username);
  await signOutAndIn(page, username);
});

test("creates an account, skipping the seed phrase check, and signs in with it", async ({
  page,
}) => {
  const username = newUsername();
  await chooseUsername(page, username);
  await page.getByRole("button", { name: "Skip for now" }).click();

  await setPassphrase(page, username);
  await signOutAndIn(page, username);
});
