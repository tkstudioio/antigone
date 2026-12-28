// The settings page of a merchant.
import type { Page } from "@playwright/test";
import { expect } from "./test";

export async function save(page: Page) {
  await page.getByRole("button", { name: "Save changes" }).click();
}

/** The link shows once every change is saved. */
export async function expectSaved(page: Page) {
  await expect(page.getByRole("link", { name: "Back to payments" })).toBeVisible();
  // The toast and the note under the form.
  await expect(page.getByText("Settings saved").first()).toBeVisible();
}
