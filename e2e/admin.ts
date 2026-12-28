// Signing in as the gateway's owner, whose seed phrase the setup drew for the run.
import type { Page } from "@playwright/test";
import { submitRestore } from "./account";
import { adminKeyOf } from "./admin-session";
import { runValue } from "./ports";
import { expect } from "./test";

/** The admin's key, for calls outside the pages (`asAdmin`, `saveFeeSettings`). */
export const adminKey = () =>
  adminKeyOf(runValue("E2E_ADMIN_WORDS"), runValue("E2E_ADMIN_PASSPHRASE"));

/** A browser not signed in yet ends on the disputes, the key unlocked. */
export async function signInAsAdmin(page: Page) {
  await submitRestore(page, runValue("E2E_ADMIN_WORDS"), runValue("E2E_ADMIN_PASSPHRASE"));
  await expect(page).toHaveURL("/admin/disputes");
}
