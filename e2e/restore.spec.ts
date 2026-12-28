// Restoring an account on a browser that does not have it, from its seed phrase and passphrase.
import type { Page } from "@playwright/test";
import { createAccountWithWords, expectDashboard, newUsername, PASSPHRASE, step } from "./account";
import { expect, test } from "./test";

test.use({ operatorOffline: true });

async function submitRestore(page: Page, words: string[], passphrase: string) {
  // The link is rendered by the browser only, so from here on React answers.
  await page.goto("/login");
  await page.getByRole("link", { name: "Restore from seed phrase" }).click();
  await expect(step(page, "Restore your account")).toBeVisible();
  await page.getByLabel("Seed phrase").fill(words.join(" "));
  await page.getByLabel("Passphrase", { exact: true }).fill(passphrase);
  await page.getByRole("button", { name: "Restore account" }).click();
}

test("restores an account on another device", async ({ page, openBrowser }) => {
  const { username, words } = await createAccountWithWords(page);

  const other = await openBrowser();
  await submitRestore(other, words, PASSPHRASE);
  await expectDashboard(other, username);
});

test("says so when no account matches", async ({ page, openBrowser, allowErrors }) => {
  const { words } = await createAccountWithWords(page);
  const other = await openBrowser();

  // Signing in with a key the server does not know is refused, and the browser logs it.
  allowErrors(/Failed to load resource: .*401/);
  await submitRestore(other, words, "amber falcon ribbon meadow");
  const notFound = step(other, "No account found");
  await expect(notFound).toBeVisible();

  await other.getByRole("button", { name: "Check my words" }).click();
  await expect(step(other, "Restore your account")).toBeVisible();
  await expect(other.getByLabel("Seed phrase")).toHaveValue(words.join(" "));

  await other.getByRole("button", { name: "Restore account" }).click();
  await expect(notFound).toBeVisible();
  await other.getByRole("button", { name: "Create it anyway" }).click();
  const username = newUsername();
  await other.getByLabel("Username").fill(username);
  await other.getByRole("button", { name: "Create account" }).click();
  await expectDashboard(other, username);
});

test("refuses a seed phrase with a typo", async ({ page }) => {
  const challenges: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/api/auth/challenge")) challenges.push(request.url());
  });

  const words = "abandon ".repeat(11).concat("about").split(" ");
  await submitRestore(page, words.with(3, "zzzz"), PASSPHRASE);

  await expect(page.getByText("These words are not a valid seed phrase.")).toBeVisible();
  expect(challenges).toEqual([]);
});
