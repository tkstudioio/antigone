import type { Page } from "@playwright/test";
import { expect, test } from "./test";

const title = (page: Page) => page.getByRole("heading", { level: 1 });

/** The pages the sidebar links to, its folders opened: path and name. */
async function sidebarPages(page: Page) {
  const sidebar = page.getByRole("complementary");
  const closed = sidebar.getByRole("button", { expanded: false });
  await expect(sidebar.getByRole("button", { name: "API", exact: true })).toBeVisible();
  while ((await closed.count()) > 0) await closed.first().click();
  const links = await sidebar
    .locator('a[href^="/docs"]')
    .evaluateAll((found) => found.map((a) => [a.getAttribute("href")!, a.textContent!] as const));
  // `/docs` is there twice, the logo first: the name of the page's own link is the one kept.
  return new Map(links);
}

test("every page of the sidebar opens", async ({ page }) => {
  // Every page of the site, one after the other.
  test.setTimeout(240_000);
  await page.goto("/docs");
  await expect(title(page)).toBeVisible();
  const pages = await sidebarPages(page);
  expect([...pages.keys()]).toEqual(
    expect.arrayContaining([
      "/docs",
      "/docs/quickstart",
      "/docs/payment-lifecycle",
      "/docs/webhooks",
      "/docs/reference/routes",
      "/docs/api/payments/createPayment",
      "/docs/api/public/getCheckoutView",
      "/docs/api/webhooks/webhook-payment-paid",
    ])
  );

  for (const [path, name] of pages) {
    const answer = await page.goto(path);
    expect(answer?.status(), path).toBe(200);
    await expect(title(page), path).toBeVisible();
    // A missing page answers 200 too, once it streams: its heading is not the link's name.
    expect(name.startsWith(await title(page).innerText()), `${path} is "${name}"`).toBe(true);
  }
});

test("the search finds the webhooks guide", async ({ page }) => {
  await page.goto("/docs");
  await page.getByRole("button", { name: /^Search/ }).click();
  const search = page.getByRole("dialog", { name: "Search" });
  await search.getByRole("combobox", { name: "Search" }).fill("webhook");
  // The page itself, not one of its sections: named by its group and title.
  await search.getByRole("option", { name: /Integrate\s*Webhooks$/ }).click();
  await expect(page).toHaveURL("/docs/webhooks");
  await expect(title(page)).toHaveText("Webhooks");
});

test("the reference shows how to create a payment", async ({ page }) => {
  await page.goto("/docs/api/payments/createPayment");
  const reference = page.getByRole("article");
  await expect(title(page)).toHaveText("Create a payment");
  await expect(reference.getByText("POST", { exact: true }).first()).toBeVisible();
  await expect(reference).toContainText("/api/v1/payments");
});
