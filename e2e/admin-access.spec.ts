// The gateway's owner: no account to create, only one to restore from its seed phrase.
import { createMerchant, step } from "./account";
import { signInAsAdmin } from "./admin";
import { expect, test } from "./test";

test.use({ operatorOffline: true });

const ADMIN_PAGES = ["/admin/disputes", "/admin/merchants", "/admin/settings", "/admin/wallet"];

test("the admin signs in with the seed phrase and lands on the disputes", async ({ page }) => {
  await signInAsAdmin(page);
  await expect(page).toHaveURL("/admin/disputes");
  await expect(step(page, "Disputes")).toBeVisible();
  // Other tests may have opened some.
  const disputes = page.getByRole("table", { name: "Disputes" });
  await expect(disputes.or(page.getByText("No open disputes"))).toBeVisible();
  // An admin is not a merchant.
  await page.goto("/dashboard");
  await expect(page).toHaveURL("/admin/disputes");
});

test("signed out, the admin's pages lead to the sign-in", async ({ page }) => {
  for (const path of ADMIN_PAGES) {
    await page.goto(path);
    await expect(page).toHaveURL("/login");
    await expect(page.getByRole("link", { name: "Create account" })).toBeVisible();
  }
  const response = await page.request.get("/api/admin/merchants");
  expect(response.status()).toBe(401);
});

test("a merchant is not let into the admin's pages", async ({ page }) => {
  const business = await createMerchant(page);
  for (const path of ADMIN_PAGES) {
    await page.goto(path);
    await expect(page).toHaveURL("/dashboard");
    // Loading a page locks the key: the merchant's own page asks for it.
    await expect(page.getByRole("dialog", { name: `Unlock ${business}` })).toBeVisible();
  }
  const response = await page.request.get("/api/admin/merchants");
  expect(response.status()).toBe(403);
});
