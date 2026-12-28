// A disputed payment through the pages: the customer's report and the chat of its three parties.
import type { Page } from "@playwright/test";
import { PAYING_TIMEOUT_MS, settles } from "./payment";
import { expect } from "./test";

/** The limit of a test of a dispute: its parties learn of each other's steps from slow polls. */
export const DISPUTE_TIMEOUT_MS = 2 * PAYING_TIMEOUT_MS;

/** On the receipt of a paid payment: puts the whole of it on hold for the reviewer. */
export async function reportProblem(customerPage: Page, reason: string) {
  const report = customerPage.getByRole("button", { name: "Report a problem" });
  // Offered once this browser has found the money on the network.
  await expect(report).toBeVisible(settles);
  await report.click();
  const dialog = customerPage.getByRole("dialog", { name: "Report a problem" });
  await dialog.getByLabel("What went wrong?").fill(reason);
  await dialog.getByRole("button", { name: "Report the problem" }).click();
  await expect(dialog).toBeHidden(settles);
  await expect(customerPage.getByRole("heading", { level: 1, name: "Under review" })).toBeVisible(
    settles
  );
}

/** A message of the dispute chat, with who wrote it and when above its text. */
export const chatMessage = (page: Page, text: string) =>
  page.getByRole("listitem").filter({ hasText: text });

/** Writes in the dispute chat of the page, which then shows the message. */
export async function say(page: Page, text: string) {
  const message = page.getByLabel("Message", { exact: true });
  await expect(message).toBeVisible(settles);
  await message.fill(text);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(chatMessage(page, text)).toBeVisible(settles);
}
