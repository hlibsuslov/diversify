import type { Locator, Page } from "@playwright/test";
import { goTo } from "../support/app.ts";
import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

const money = async (el: Locator) => Number((await el.innerText()).replace("−", "-").replace(/[^\d.-]/g, ""));
const figure = (page: Page, label: string) => page.locator("main dl > div").filter({ hasText: label }).locator("dd").first();
const table = (page: Page) => page.getByRole("table");
const worthNow = (page: Page) => page.getByText(t("portfolio.worthNow"), { exact: true }).locator("+ p");
const split = (page: Page) => page.getByRole("region", { name: t("portfolio.split.title") }).getByRole("listitem");

test("the portfolio adds up: the headline, the assets and each split show the same money", async ({ page }) => {
  await page.goto("/");
  await goTo(page, "portfolio");
  await expect(table(page)).toBeVisible();
  const worth = await money(worthNow(page));
  expect(worth).toBeGreaterThan(0);

  const rows = table(page).locator("tbody tr");
  let sum = 0;
  for (const row of await rows.all()) sum += await money(row.getByRole("cell").nth(4));
  expect(sum).toBeCloseTo(worth, 0);

  for (const view of ["strategy", "kind", "chain"] as const) {
    await page.getByRole("radio", { name: t(`portfolio.split.${view}`), exact: true }).click();
    let parts = 0;
    for (const item of await split(page).all()) parts += await money(item.locator("span.tabular-nums").first());
    expect(parts, view).toBeCloseTo(worth, 0);
  }
});

test("a strategy picked in the split narrows the whole page, and the link keeps it", async ({ page }) => {
  await page.goto("/portfolio");
  const name = "Gold and Visa across chains";
  const all = await money(worthNow(page));
  await split(page).getByRole("button", { name }).click();
  await expect(page).toHaveURL(/strategy=s_lanes/);
  await expect.poll(() => money(worthNow(page))).toBeLessThan(all);
  await page.reload();
  await expect(page.getByRole("combobox", { name: t("portfolio.strategyLabel") })).toHaveText(name);
  // One strategy is no split by strategies.
  await expect(page.getByRole("radio", { name: t("portfolio.split.strategy"), exact: true })).toHaveCount(0);
});

test("an asset opens into its price, buys and places; the list sorts and filters by kind", async ({ page }) => {
  await page.goto("/portfolio");
  const open = page.getByRole("button", { name: t("portfolio.showAsset", { symbol: "LINK" }) });
  await open.click();
  await expect(page.getByRole("img", { name: t("portfolio.priceChart", { symbol: "LINK" }) })).toBeVisible();
  await expect(table(page).getByText(t("portfolio.byHand"))).toBeVisible();
  await page.getByRole("button", { name: t("portfolio.hideAsset", { symbol: "LINK" }) }).click();

  await page.getByRole("button", { name: t("portfolio.profit"), exact: true }).click();
  await expect(table(page).getByRole("columnheader", { name: t("portfolio.profit") })).toHaveAttribute("aria-sort", "descending");
  const profits: number[] = [];
  for (const row of await table(page).locator("tbody tr").all()) {
    const cell = row.getByRole("cell").nth(5).locator("span.font-medium");
    if (await cell.count()) profits.push(await money(cell));
  }
  expect(profits).toEqual([...profits].sort((a, b) => b - a));

  await page.getByRole("radio", { name: t("portfolio.kinds.stock"), exact: true }).click();
  await expect(table(page).locator("tbody tr")).toHaveCount(1);
  await expect(table(page).getByText("Visa")).toBeVisible();
});

test("a period says what prices did apart from the money added", async ({ page }) => {
  await page.goto("/portfolio");
  const period = page.locator("[data-slot=period]");
  await expect(period).toHaveText("");
  await page.getByRole("radio", { name: t("portfolio.ranges.30") }).click();
  await expect(period).toContainText("put in");
  await page.getByRole("radio", { name: t("portfolio.profit"), exact: true }).click();
  await expect(page.getByRole("img", { name: t("portfolio.profitChart") })).toBeVisible();
});

test("real and test trades are shown apart", async ({ page }) => {
  await page.goto("/portfolio");
  const real = await money(figure(page, t("portfolio.putIn")));
  await page.getByRole("radio", { name: t("portfolio.paper"), exact: true }).click();
  await expect(page).toHaveURL(/mode=paper/);
  await expect.poll(() => money(figure(page, t("portfolio.putIn")))).not.toBe(real);
  await expect(page.getByRole("radio", { name: t("portfolio.paper"), exact: true })).toBeChecked();
});

test("an empty account says how the portfolio starts, and the old address leads here", async ({ page }) => {
  await page.goto("/analytics?mock=empty");
  await expect(page).toHaveURL(/\/portfolio/);
  await page.goto("/portfolio?mock=empty");
  await expect(page.getByText(t("portfolio.emptyTitle"))).toBeVisible();
});

test("a link to a strategy without buys says so and leads back to all of them", async ({ page }) => {
  await page.goto("/portfolio?strategy=gone");
  await expect(page.getByText(t("portfolio.emptyScope"))).toBeVisible();
  const picker = page.getByRole("combobox", { name: t("portfolio.strategyLabel") });
  await expect(picker).toHaveText(t("portfolio.unknownStrategy"));
  await picker.click();
  await page.getByRole("option", { name: t("portfolio.allStrategies") }).click();
  await expect(table(page)).toBeVisible();
});
