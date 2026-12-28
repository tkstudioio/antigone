// The gateway's owner: no account to create, only one to restore from its seed phrase.
import { signInAsAdmin } from "./admin";
import { expect, test } from "./test";

test.use({ operatorOffline: true });

test("the admin signs in with the seed phrase and lands on the disputes", async ({ page }) => {
  await signInAsAdmin(page);
  await expect(page).toHaveURL("/admin/disputes");
  await expect(page.getByText("No open disputes")).toBeVisible();
  // An admin is not a merchant.
  await page.goto("/dashboard");
  await expect(page).toHaveURL("/admin/disputes");
});
