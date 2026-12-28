import { createAccount, PASSPHRASE, step } from "./account";
import { OPERATOR_URL } from "./ports";
import { expect, test } from "./test";

// The stand-in operator answers its info only: the wallet finds nobody to talk to.
test.use({ operatorOffline: true });

test("a new merchant completes the setup and can take payments", async ({ page }) => {
  const username = await createAccount(page);
  const business = `Caffè ${username}`;

  // 1. The business, with the username suggested.
  await expect(step(page, "What is your business called?")).toBeVisible();
  const name = page.getByLabel("Business name");
  await expect(name).toHaveValue(username);
  await name.fill(business);
  await page.getByRole("button", { name: "Continue" }).click();

  // 2. The money, into this account's own wallet unless the merchant says otherwise.
  await expect(step(page, "Where should your money arrive?")).toBeVisible();
  const wallet = page.getByRole("radio", { name: /Into your Antigone wallet/ });
  await expect(wallet).toBeChecked();
  const shown = page.getByText(/^tark1\w+…\w+$/);
  await expect(shown).toBeVisible();
  const [start, end] = (await shown.innerText()).split("…");
  await page.getByRole("button", { name: "Finish setup" }).click();

  // 3. Ready.
  await expect(step(page, "You're ready to get paid")).toBeVisible();
  await page.getByRole("button", { name: "Go to payments" }).click();
  await expect(step(page, "Payments")).toBeVisible();
  await expect(page.getByRole("button", { name: "New payment" })).toBeEnabled();

  // What was saved is what the merchant chose.
  const response = await page.request.get("/api/merchant/settings");
  expect(response.status()).toBe(200);
  const { merchant } = await response.json();
  expect(merchant.displayName).toBe(business);
  expect(merchant.payoutAddress.startsWith(start)).toBe(true);
  expect(merchant.payoutAddress.endsWith(end)).toBe(true);

  // The setup is done for good: after a reload the account only has to be unlocked.
  await page.reload();
  const unlock = page.getByRole("dialog", { name: `Unlock ${username}` });
  await unlock.getByLabel("Passphrase", { exact: true }).fill(PASSPHRASE);
  await unlock.getByRole("button", { name: "Unlock" }).click();
  await expect(unlock).toBeHidden();
  await expect(step(page, "Payments")).toBeVisible();

  // Settings fills its form only with values this browser verified as signed by the merchant's key.
  await page.getByRole("link", { name: "Settings" }).click();
  await expect(page).toHaveURL("/settings");
  await expect(page.getByLabel("Business name")).toHaveValue(business);
  await expect(wallet).toBeChecked();
});

test("without the operator the setup says why it cannot be finished, and recovers", async ({
  page,
}) => {
  const operatorInfo = `${OPERATOR_URL}/v1/info`;
  await page.route(operatorInfo, (route) => route.abort());
  await createAccount(page);
  await page.getByRole("button", { name: "Continue" }).click();

  // The wallet's address cannot be derived: the button is disabled, and the page says why.
  const finish = page.getByRole("button", { name: "Finish setup" });
  const reason = page.getByRole("alert").filter({ hasText: "couldn't get your wallet address" });
  await expect(reason).toBeVisible();
  await expect(finish).toBeDisabled();
  await expect(finish).toHaveAccessibleDescription(/couldn't get your wallet address/);

  // Another address does not need the operator.
  await page.getByRole("radio", { name: /Another Arkade address/ }).click();
  await expect(reason).toBeHidden();
  await expect(finish).toBeEnabled();
  await page.getByRole("radio", { name: /Into your Antigone wallet/ }).click();
  await expect(finish).toBeDisabled();

  // The operator is back.
  await page.unroute(operatorInfo);
  await reason.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByText(/^tark1\w+…\w+$/)).toBeVisible();
  await expect(reason).toBeHidden();
  await finish.click();
  await expect(step(page, "You're ready to get paid")).toBeVisible();
});
