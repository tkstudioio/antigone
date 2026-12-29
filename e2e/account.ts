// Creating an account through the pages, for every test that needs a signed-in merchant.
import { randomBytes } from "node:crypto";
import type { Locator, Page } from "@playwright/test";
import { validateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import { ADMIN_USERNAME } from "./admin-session";
import { runValue } from "./ports";
import { expect } from "./test";

export const PASSPHRASE = "violet harbor cactus lantern";

export const step = (page: Page, title: string) =>
  page.getByRole("heading", { level: 1, name: title });

export const newUsername = () => `e2e-${randomBytes(4).toString("hex")}`;

/**
 * `fill` for a secret of the run: the message of a failure does not hold what was typed. The trace
 * still does: do not share it.
 */
export async function fillSecret(field: Locator, value: string, what: string) {
  await expect(field).toBeEditable();
  await field.fill(value).catch(() => {
    throw new Error(`Could not type ${what}`);
  });
}

/** Answers the "Unlock {username}" dialog of a signed-in page whose key is gone (a reload). */
export async function unlock(page: Page, username: string) {
  const dialog = page.getByRole("dialog", { name: `Unlock ${username}` });
  const passphrase = username === ADMIN_USERNAME ? runValue("E2E_ADMIN_PASSPHRASE") : PASSPHRASE;
  await fillSecret(dialog.getByLabel("Passphrase", { exact: true }), passphrase, "the passphrase");
  await dialog.getByRole("button", { name: "Unlock", exact: true }).click();
  await expect(dialog).toBeHidden();
}

/** From the sign-in page to the seed phrase; returns the words shown. */
export async function chooseUsername(page: Page, username: string) {
  // The button is rendered by the browser only, so from here on React answers.
  await page.goto("/login");
  await page.getByRole("link", { name: "Create account" }).click();

  await expect(step(page, "Choose a username")).toBeVisible();
  await page.getByLabel("Username").fill(username);
  await page.getByRole("button", { name: "Continue" }).click();

  await expect(step(page, "Write down your seed phrase")).toBeVisible();
  const items = page.getByRole("listitem").filter({ hasText: /^\d+[a-z]+$/ });
  await expect(items).toHaveCount(12);
  for (const item of await items.all()) await expect(item).toBeVisible();
  const numbered = await items.allTextContents();
  const words = numbered.map((text) => text.replace(/^\d+/, ""));
  expect(numbered).toEqual(words.map((word, i) => `${i + 1}${word}`));
  expect(validateMnemonic(words.join(" "), wordlist), "a valid BIP39 seed phrase").toBe(true);

  await page.getByRole("button", { name: "I wrote them down" }).click();
  await expect(step(page, "Check your copy")).toBeVisible();
  return words;
}

/** The last step: the account is created and its owner lands on the dashboard, signed in. */
export async function setPassphrase(page: Page, username: string) {
  await expect(step(page, "Set a passphrase")).toBeVisible();
  // A page left by a link stays in the document, hidden: after signing out, that is the sign-in form.
  const passphrase = page.getByLabel("Passphrase", { exact: true }).filter({ visible: true });
  await passphrase.fill(PASSPHRASE);
  await page.getByLabel("Confirm passphrase", { exact: true }).fill(PASSPHRASE);
  await page.getByRole("button", { name: "Create account" }).click();

  await expect(page.getByText("Your account is ready")).toBeVisible();
  await expectDashboard(page, username);
}

export async function expectDashboard(page: Page, username: string) {
  await expect(page).toHaveURL("/dashboard");
  // A new merchant is asked for the business first; an account that is not signed in or is locked is not.
  await expect(step(page, "What is your business called?")).toBeVisible();
  await expect(page.getByRole("button", { name: "Account menu" })).toContainText(username);
}

/** A new account, signed in on its dashboard, with the setup still to do; returns its username. */
export async function createAccount(page: Page) {
  const { username } = await createAccountWithWords(page);
  return username;
}

/** `createAccount`, for a test that also needs the seed phrase, to restore the account. */
export async function createAccountWithWords(page: Page) {
  const username = newUsername();
  const words = await chooseUsername(page, username);
  await page.getByRole("button", { name: "Skip for now" }).click();
  await setPassphrase(page, username);
  return { username, words };
}

/** From the sign-in page to the restore form, filled in and sent. */
export async function submitRestore(page: Page, words: string, passphrase: string) {
  // The link is rendered by the browser only, so from here on React answers.
  await page.goto("/login");
  await page.getByRole("link", { name: "Restore from seed phrase" }).click();
  await expect(step(page, "Restore your account")).toBeVisible();
  await fillSecret(page.getByLabel("Seed phrase"), words, "the seed phrase");
  await fillSecret(page.getByLabel("Passphrase", { exact: true }), passphrase, "the passphrase");
  await page.getByRole("button", { name: "Restore account" }).click();
}

/** By the menu: loading the address would lock the key. */
export async function openFromMenu(
  page: Page,
  title: "Payments" | "Wallet" | "Settings" | "Webhooks" | "API keys" | "Merchants",
  heading: string = title
) {
  // On a small screen the menu is a sheet, which closes itself as a link is followed.
  const sheet = page.getByRole("button", { name: "Open navigation" });
  if (await sheet.isVisible()) await sheet.click();
  await page.getByRole("link", { name: title, exact: true }).first().click();
  await expect(step(page, heading)).toBeVisible();
}

export async function signOut(page: Page) {
  await page.getByRole("button", { name: "Account menu" }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page).toHaveURL("/login");
}

/** From the first step of the setup to its end: the suggested name, this wallet, prices in `currency`. */
export async function completeSetup(page: Page, currency = "Bitcoin (sats)") {
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(step(page, "Where should your money arrive?")).toBeVisible();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("radio", { name: currency }).check();
  await page.getByRole("button", { name: "Finish setup" }).click();
}

/** A new merchant with the setup done, on the payments page, pricing in sats unless told; returns the business name. */
export async function createMerchant(page: Page, currency?: string) {
  const username = await createAccount(page);
  await completeSetup(page, currency);
  await page.getByRole("button", { name: "Go to payments" }).click();
  await expect(step(page, "Payments")).toBeVisible();
  return username;
}
