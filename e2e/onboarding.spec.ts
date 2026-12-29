import { completeSetup, createAccount, PASSPHRASE, step } from "./account";
import { OPERATOR_URL } from "./ports";
import { expect, test } from "./test";

// The stand-in operator answers its info only: the wallet finds nobody to talk to.
test.use({ operatorOffline: true });

const CURRENCIES = ["Euro (€)", "US dollar ($)", "Bitcoin (sats)"];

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
  await page.getByRole("button", { name: "Continue" }).click();

  // 3. The currency of its prices, with nothing chosen for it.
  await expect(step(page, "Which currency do you price in?")).toBeVisible();
  await expect(
    page.getByText("Customers pay in Bitcoin. You can change it later in Settings.")
  ).toBeVisible();
  for (const name of CURRENCIES) await expect(page.getByRole("radio", { name })).not.toBeChecked();
  const finish = page.getByRole("button", { name: "Finish setup" });
  await expect(finish).toBeDisabled();
  await page.getByRole("radio", { name: "Euro (€)" }).check();
  await finish.click();

  // 4. Ready.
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
  expect(merchant.defaultCurrency).toBe("EUR");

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
  await expect(page.getByRole("radio", { name: "Euro (€)" })).toBeChecked();
});

test("a currency that could not be saved is retried alone", async ({ page, allowErrors }) => {
  await createAccount(page);
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "PUT") writes.push(new URL(request.url()).pathname);
  });
  let failures = 1;
  await page.route("**/api/merchant/checkout-settings", (route) =>
    failures-- > 0 ? route.fulfill({ status: 500, json: { error: "Not saved" } }) : route.fallback()
  );
  allowErrors(/500/, /checkout-settings/);

  await completeSetup(page, "US dollar ($)");

  // The business is saved, yet the setup stays on this step and says what is left.
  await expect(page.getByRole("alert").filter({ hasText: "your currency is not" })).toBeVisible();
  await expect(step(page, "Which currency do you price in?")).toBeVisible();
  await expect(page.getByRole("radio", { name: "US dollar ($)" })).toBeChecked();

  await page.getByRole("button", { name: "Finish setup" }).click();
  await expect(step(page, "You're ready to get paid")).toBeVisible();
  expect(writes).toEqual([
    "/api/merchant/settings",
    "/api/merchant/checkout-settings",
    "/api/merchant/checkout-settings",
  ]);
  const { merchant } = await (await page.request.get("/api/merchant/settings")).json();
  expect(merchant.defaultCurrency).toBe("USD");
});

test("without the operator the setup says why it cannot be finished, and recovers", async ({
  page,
}) => {
  const operatorInfo = `${OPERATOR_URL}/v1/info`;
  await page.route(operatorInfo, (route) => route.abort());
  await createAccount(page);
  await page.getByRole("button", { name: "Continue" }).click();

  // The wallet's address cannot be derived: the button is disabled, and the page says why.
  const finish = page.getByRole("button", { name: "Continue" });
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
  await page.getByRole("radio", { name: "Bitcoin (sats)" }).check();
  await page.getByRole("button", { name: "Finish setup" }).click();
  await expect(step(page, "You're ready to get paid")).toBeVisible();
});
