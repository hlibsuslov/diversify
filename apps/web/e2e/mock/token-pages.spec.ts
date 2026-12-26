import type { Page } from "@playwright/test";
import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

// ?mock=bulk adds a catalog the size of a synced one, so there are many pages to turn.
const CATALOG = "/strategies/tokens?mock=bulk";

const pager = (page: Page) => page.getByRole("navigation", { name: t("common.pagination") });
const pageButton = (page: Page, n: number | string) => pager(page).getByRole("button", { name: t("common.page", { page: String(n) }), exact: true });
const rows = (page: Page) => page.locator("main tbody tr");
const range = (page: Page, from: string, to: string) =>
  page.getByText(new RegExp(`^${t("common.pageRange", { from, to, total: "§" }).replace("§", "[\\d,]+")}$`));
const sizeSelect = (page: Page) => page.getByRole("combobox", { name: t("common.perPage") });

async function chooseSize(page: Page, size: number) {
  await sizeSelect(page).click();
  await page.getByRole("option", { name: String(size), exact: true }).click();
}

test("the page size is chosen, written in the address and remembered", async ({ page }) => {
  await page.goto(CATALOG);
  await expect(rows(page)).toHaveCount(50);
  await chooseSize(page, 100);
  await expect(page).toHaveURL(/size=100/);
  await expect(rows(page)).toHaveCount(100);
  await expect(range(page, "1", "100")).toBeVisible();

  await page.goto(CATALOG);
  await expect(rows(page)).toHaveCount(100);
  // A link to a page without a size was made with the default one.
  await page.goto(`${CATALOG}&page=1`);
  await expect(range(page, "51", "100")).toBeVisible();
});

test("another size keeps the first row on screen on the page", async ({ page }) => {
  await page.goto(`${CATALOG}&page=3&size=100`);
  await expect(rows(page)).toHaveCount(100);
  await rows(page)
    .nth(60)
    .evaluate((el) => window.scrollBy(0, el.getBoundingClientRect().top - 72));
  const kept = await rows(page).nth(60).getByRole("button").nth(1).getAttribute("aria-label");
  await chooseSize(page, 50);
  // Row 361 of all is on the eighth page of 50.
  await expect(range(page, "351", "400")).toBeVisible();
  await expect(rows(page).nth(10).getByRole("button").nth(1)).toHaveAttribute("aria-label", kept ?? "");
  await expect(rows(page).nth(10)).toBeInViewport();
});

test("pages are turned, jumped to and walked back", async ({ page }) => {
  await page.goto(CATALOG);
  await expect(pageButton(page, 1)).toHaveAttribute("aria-current", "page");
  await pager(page)
    .getByRole("button", { name: t("common.next") })
    .click();
  await expect(page).toHaveURL(/page=1(&|$)/);
  await expect(range(page, "51", "100")).toBeVisible();
  // The new page starts at its top.
  await expect(rows(page).first()).toBeInViewport();

  const jump = page.getByRole("textbox", { name: t("common.goToPage") });
  await jump.fill("40");
  await jump.press("Enter");
  await expect(range(page, "1,951", "2,000")).toBeVisible();
  await expect(pageButton(page, 40)).toHaveAttribute("aria-current", "page");
  await expect(jump).toHaveValue("");

  await page.goBack();
  await expect(range(page, "51", "100")).toBeVisible();
  await page.goBack();
  await expect(range(page, "1", "50")).toBeVisible();
  await expect(page).not.toHaveURL(/page=/);

  await test.step("a page past the end falls back to the last one", async () => {
    await page.goto(`${CATALOG}&page=9999&size=500`);
    await expect(pager(page).locator('[aria-current="page"]')).toBeVisible();
    await expect(page).not.toHaveURL(/page=9999/);
    await expect(rows(page).first()).toBeVisible();
    await expect(pager(page).getByRole("button", { name: t("common.next") })).toHaveAttribute("aria-disabled", "true");
  });
});

test("a filter goes back to the first page and keeps the size", async ({ page }) => {
  await page.goto(`${CATALOG}&page=4&size=100`);
  await expect(rows(page)).toHaveCount(100);
  await page.getByRole("searchbox", { name: t("tokens.filters.search") }).fill("coin");
  await expect(page).not.toHaveURL(/page=/);
  await expect(page).toHaveURL(/size=100/);
});

test("on a phone the pager stays on screen and nothing scrolls sideways", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto(`${CATALOG}&page=20`);
  await expect(rows(page)).toHaveCount(50);
  await expect(pager(page)).toBeInViewport();
  await expect(sizeSelect(page)).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
});
