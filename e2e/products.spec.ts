import { expect, test } from "./test";

const products = [
  {
    path: "/products/api",
    name: "API",
    title: /API/,
    heading: "One call creates the payment. We host the rest.",
    action: "Open the quickstart",
    href: "/docs/quickstart",
  },
  {
    path: "/products/app",
    name: "Mobile app",
    title: /Mobile app/,
    heading: "Your phone is the till.",
    action: "Create a merchant account",
    href: "/create",
  },
  {
    path: "/products/dashboard",
    name: "Dashboard",
    title: /Dashboard/,
    heading: "Every payment in one place.",
    action: "Create a merchant account",
    href: "/create",
  },
];

for (const product of products)
  test(`the ${product.name} page explains the product`, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 780 });
    const response = await page.goto(product.path);
    expect(response?.status()).toBe(200);
    await expect(page).toHaveTitle(product.title);
    await expect(page.getByRole("heading", { level: 1, name: product.heading })).toBeVisible();
    const action = page.getByRole("main").getByRole("link", { name: product.action });
    await expect(action.first()).toHaveAttribute("href", product.href);
    // The wrapper clips what overflows, so measure every element that does not scroll by itself.
    const tooWide = await page.evaluate(() =>
      [...document.querySelectorAll("main h1, main h2, main h3, main p, main a, main figure")]
        .filter((element) => element.getBoundingClientRect().right > window.innerWidth + 1)
        .map((element) => element.outerHTML.slice(0, 120))
    );
    expect(tooWide).toEqual([]);

    await page.setViewportSize({ width: 1280, height: 800 });
    const current = page.getByRole("navigation", { name: "Main" }).locator("[aria-current=page]");
    await expect(current).toHaveText([product.name]);
  });

test("the header follows a navigation", async ({ page }) => {
  await page.goto("/");
  const nav = page.getByRole("navigation", { name: "Main" });
  await expect(nav.getByRole("link", { name: "API", exact: true })).toBeVisible();
  await expect(nav.locator("[aria-current=page]")).toHaveCount(0);
  await nav.getByRole("link", { name: "API", exact: true }).click();
  await expect(page).toHaveURL("/products/api");
  await expect(nav.locator("[aria-current=page]")).toHaveText(["API"]);
});

test("the app page says it is a closed alpha and what works today", async ({ page }) => {
  await page.goto("/products/app");
  const main = page.getByRole("main");
  await expect(main.getByText(/closed alpha/i).first()).toBeVisible();
  await expect(
    main.getByRole("link", { name: /download|invit|app store|testflight/i })
  ).toHaveCount(0);
  await expect(main.getByRole("link", { name: /dashboard/i }).first()).toHaveAttribute(
    "href",
    "/products/dashboard"
  );
});

test("the dashboard page leads to the protection on the homepage", async ({ page }) => {
  await page.goto("/products/dashboard");
  await page.getByRole("main").locator('a[href="/#protection"]').first().click();
  await expect(page).toHaveURL("/#protection");
  const title = page.getByRole("heading", { name: /A stranger can buy from you/ });
  await expect(title).toBeInViewport();
  const header = await page.getByRole("banner").boundingBox();
  await expect.poll(async () => (await title.boundingBox())!.y).toBeGreaterThan(header!.height);
});

test("the footer's links lead to pages that exist", async ({ page }) => {
  await page.goto("/");
  const hrefs = await page
    .getByRole("contentinfo")
    .getByRole("link")
    .evaluateAll((links) => links.map((link) => link.getAttribute("href")!));
  expect(hrefs).toContain("/docs/reference");
  for (const href of hrefs) {
    await page.goto(href);
    // A missing docs page answers 200 with the "not found" page.
    await expect(page.getByRole("heading", { level: 1 }).first(), href).toBeVisible();
    await expect(page.getByText("This page could not be found"), href).toHaveCount(0);
  }
});

test("the API page asks for one Idempotency-Key per checkout attempt", async ({ page }) => {
  // The order number alone would return the expired payment for ever (content/docs/errors.mdx).
  await page.goto("/products/api");
  await expect(page.getByText(/one Idempotency-Key per checkout attempt/i)).toBeVisible();
  await expect(page.getByText("Idempotency-Key: order-1042:1")).toBeVisible();
});

test("the dashboard page says until when a link can be cancelled", async ({ page }) => {
  await page.goto("/products/dashboard");
  await expect(page.getByText(/cancel it until the customer starts paying/)).toBeVisible();
});
