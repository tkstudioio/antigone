import { expect, test } from "./test";

test("the home page renders and offers to open an account", async ({ page }) => {
  const response = await page.goto("/");
  expect(response?.status()).toBe(200);
  // Without the header the CSP check of `./test` would prove nothing.
  expect(response?.headers()["content-security-policy"]).toContain("default-src 'self'");

  await expect(page.getByRole("heading", { level: 1, name: /get paid in bitcoin/i })).toBeVisible();
  const openAccount = page
    .getByRole("main")
    .getByRole("link", { name: /create a merchant account/i });
  await expect(openAccount.first()).toBeVisible();
  await expect(openAccount.first()).toHaveAttribute("href", "/create");

  // An answer opens only once React runs on the page, so errors of its start are seen too; getting
  // there also loads the images further down.
  await page.getByRole("button", { name: "What does it cost?" }).click();
  await expect(page.getByText(/1% of each payment/)).toBeVisible();
});
