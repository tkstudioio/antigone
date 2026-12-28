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

test("the header leads to every product and the docs", async ({ page }) => {
  await page.goto("/");
  const nav = page.getByRole("navigation", { name: "Main" });
  for (const [name, href] of [
    ["Dashboard", "/products/dashboard"],
    ["API", "/products/api"],
    ["Mobile app", "/products/app"],
    ["Docs", "/docs"],
  ])
    await expect(nav.getByRole("link", { name, exact: true })).toHaveAttribute("href", href);
});

test("each way of selling leads to its product", async ({ page }) => {
  await page.goto("/");
  const ways = page.getByRole("region", { name: "How do you sell?" });
  for (const [name, href, id] of [
    ["At the counter", "/products/app", "pos"],
    ["With a link", "/products/dashboard", "link"],
    ["On your website", "/products/api", "integrate"],
  ]) {
    await expect(ways.getByRole("link", { name })).toHaveAttribute("href", href);
    // `#pos` and `#integrate` were sections of this page.
    await expect(ways.locator(`#${id}`)).toHaveCount(1);
  }
  await expect(page.getByText("The customer confirms the order in the app")).toBeVisible();
  await expect(page.getByText(/closed alpha/).first()).toBeVisible();
});
