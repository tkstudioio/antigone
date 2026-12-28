// Signing in as the gateway's owner, whose seed phrase the setup drew for the run.
import type { Page } from "@playwright/test";
import { fillSecret, step } from "./account";
import { adminKeyOf } from "./fee-settings";
import { runValue } from "./ports";
import { expect } from "./test";

/** The admin's key, for calls outside the pages (`asAdmin`, `saveFeeSettings`). */
export const adminKey = () =>
  adminKeyOf(runValue("E2E_ADMIN_WORDS"), runValue("E2E_ADMIN_PASSPHRASE"));

/** A browser not signed in yet ends on the disputes, the key unlocked. */
export async function signInAsAdmin(page: Page) {
  // The link is rendered by the browser only, so from here on React answers.
  await page.goto("/login");
  await page.getByRole("link", { name: "Restore from seed phrase" }).click();
  await expect(step(page, "Restore your account")).toBeVisible();
  await fillSecret(
    page.getByLabel("Seed phrase"),
    runValue("E2E_ADMIN_WORDS"),
    "the admin's seed phrase"
  );
  await fillSecret(
    page.getByLabel("Passphrase", { exact: true }),
    runValue("E2E_ADMIN_PASSPHRASE"),
    "the admin's passphrase"
  );
  await page.getByRole("button", { name: "Restore account" }).click();
  await expect(page).toHaveURL("/admin/disputes");
}
