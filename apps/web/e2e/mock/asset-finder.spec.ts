import type { Locator, Page } from "@playwright/test";
import { expect, test } from "../support/fixtures.ts";
import { t, tPlural } from "../support/i18n.ts";

async function openFinder(page: Page, mock = ""): Promise<Locator> {
  await page.goto(`/baskets${mock && `?mock=${mock}`}`);
  await page.getByRole("button", { name: t("baskets.finder.trigger") }).click();
  const finder = page.getByRole("dialog", { name: t("baskets.finder.title") });
  // The window grows a little as it opens.
  await finder.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  return finder;
}
const nav = (finder: Locator, name: string) => finder.getByRole("navigation").getByRole("button", { name, exact: true });
const kind = (finder: Locator, k: "all" | "crypto" | "stock" | "etf" | "commodity") => nav(finder, t(`baskets.finder.kinds.${k}`));
const row = (finder: Locator, ticker: string) =>
  finder.getByRole("row").filter({ has: finder.page().getByRole("button", { name: new RegExp(`^${ticker} `) }) });
const search = (finder: Locator) => finder.getByRole("textbox", { name: t("baskets.finder.searchLabel") });
const amount = (finder: Locator) => finder.getByRole("textbox", { name: t("baskets.finder.amount") });
const tickers = (finder: Locator) => finder.locator("[data-asset]").evaluateAll((all) => all.map((el) => el.firstElementChild?.textContent));

test("asset finder: an asset is found and opened; the engine names the issuer and chain, and gold is the issuer's token only", async ({ page }) => {
  const finder = await openFinder(page);

  await test.step("a stock: every issuer, one recommended, why each other isn't, and what the cost counts", async () => {
    await search(finder).fill("NVDA");
    await finder.getByRole("button", { name: /^NVDA/ }).first().click();
    const result = finder.getByTestId("placement-result");
    await expect(result.getByText(t("compare.best"), { exact: true })).toHaveCount(1);
    await expect(result.getByText("Ondo", { exact: true }).first()).toBeVisible();
    await expect(result.getByText("xStocks", { exact: true }).first()).toBeVisible();
    const lines = finder.getByTestId("chain-comparison").getByRole("listitem");
    await expect(lines.first()).toContainText(t("compare.best"));
    await expect(lines.filter({ hasText: "Ethereum" })).toContainText(t("compare.why.halted"));
    await expect(lines.filter({ hasText: "KyberSwap" })).toHaveCount(1);
    await expect(finder.getByText(t("compare.legendNoMove", { usd: "$5" }))).toBeVisible();
    await finder.getByLabel(t("baskets.finder.deposit")).click();
    await page.getByRole("option", { name: /USDT · Ethereum/ }).click();
    await expect(finder.getByText(t("compare.legend", { usd: "$5" }))).toBeVisible();
  });

  await test.step("crypto: a name finds its ticker, placed from the chosen token; the word survives another category", async () => {
    await search(finder).fill("chainlink");
    await expect.poll(() => tickers(finder)).toEqual(["LINK"]);
    await kind(finder, "crypto").click();
    await expect(search(finder)).toHaveValue("chainlink");
    await finder.getByRole("button", { name: /^LINK/ }).click();
    await expect(finder.getByTestId("placement-result").getByText("LINK").first()).toBeVisible();
  });

  await test.step("gold: Tether's and Paxos' tokens, on Ethereum", async () => {
    await search(finder).fill("");
    await kind(finder, "commodity").click();
    await finder.getByRole("button", { name: /^XAUt/ }).click();
    const result = finder.getByTestId("placement-result");
    await expect(result.getByText("Tether", { exact: true })).toBeVisible();
    await expect(result.getByText("Paxos", { exact: true })).toBeVisible();
    // One line per issuer, both on Ethereum (the recommendation line above them names the chain too).
    await expect(result.getByRole("listitem").filter({ hasText: "Ethereum" })).toHaveCount(2);
  });
});

test("asset finder: categories without typing, what a row costs, and why it can't be bought", async ({ page }) => {
  const finder = await openFinder(page);

  await test.step("funds, priced for $5; leveraged ones only under their theme, with why", async () => {
    await kind(finder, "etf").click();
    await expect(row(finder, "SPY")).toContainText("S&P 500");
    await expect(row(finder, "SPY")).toContainText("xStocks");
    await expect(row(finder, "SPY")).toContainText("< $0.01");
    await expect(row(finder, "SPY")).toContainText(t("baskets.finder.yes"));
    await expect(row(finder, "DGRW")).toContainText(t("baskets.finder.marketClosed"));
    await expect(row(finder, "TQQQ")).toHaveCount(0);
    await nav(finder, t("baskets.finder.themes.bonds")).click();
    await expect(row(finder, "TLT")).toBeVisible();
    await expect(row(finder, "SPY")).toHaveCount(0);
    await nav(finder, t("baskets.finder.themes.leveraged")).click();
    await expect(finder.getByText(t("baskets.finder.leveragedNote"))).toBeVisible();
    await expect(finder.getByRole("button", { name: /^SQQQ/ })).toHaveAccessibleName(new RegExp(t("baskets.finder.inverse")));
  });

  await test.step("metal tokens told from fund shares; futures said; an unknown cost is not zero", async () => {
    await kind(finder, "commodity").click();
    await expect(row(finder, "PAXG")).toContainText(t("baskets.finder.ounce"));
    await expect(row(finder, "SLV")).toContainText(t("baskets.finder.fund"));
    await expect(finder.getByRole("button", { name: /^USO/ })).toHaveAccessibleName(new RegExp(t("baskets.finder.holds.futures")));
    await expect(row(finder, "GLTR")).toContainText("—");
    await expect(row(finder, "GLTR")).toContainText(t("baskets.finder.measuring"));
  });

  await test.step("when only the amount is in the way the row says from what, and the reason is a hover away", async () => {
    const min = row(finder, "XAUt").getByText(t("baskets.finder.from", { usd: "$6" }));
    await min.hover();
    await expect(page.getByRole("tooltip")).toContainText(t("compare.why.network_fee", { usd: "$6" }));
    await amount(finder).fill("0.5");
    await expect(finder.getByRole("columnheader").last()).toHaveText(t("baskets.finder.col.available", { usd: "$0.50" }));
    await expect(row(finder, "SLV")).toContainText(t("baskets.finder.from", { usd: "$1" }));
    // What is no amount keeps the last good one.
    await amount(finder).fill("abc");
    await expect(amount(finder)).toHaveAttribute("aria-invalid", "true");
    await expect(finder.getByRole("columnheader").last()).toHaveText(t("baskets.finder.col.available", { usd: "$0.50" }));
  });
});

test("asset finder: the window keeps its size, and an opened asset gives back the list as it was", async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  const finder = await openFinder(page);
  const size = await finder.boundingBox();
  expect(Math.round(size!.width)).toBe(Math.round(1366 * 0.92));
  expect(Math.round(size!.height)).toBe(Math.round(768 * 0.88));
  const same = async () => expect(await finder.boundingBox()).toEqual(size);
  await expect(search(finder)).toBeFocused();

  await kind(finder, "etf").click();
  await same();
  await expect(row(finder, "SPY")).toBeVisible();
  await same();
  const list = finder.getByRole("table");
  await list.evaluate((el) => el.scrollTo(0, 150));
  const at = await list.evaluate((el) => el.scrollTop);
  expect(at).toBeGreaterThan(0);

  await finder.getByRole("button", { name: /^TLT/ }).click();
  await expect(finder.getByTestId("placement-result")).toBeVisible();
  await same();
  // Escape leaves the asset first, then the window.
  await page.keyboard.press("Escape");
  await expect(finder.getByTestId("placement-result")).toHaveCount(0);
  await expect(finder.getByRole("button", { name: /^TLT/ })).toBeFocused();
  expect(await list.evaluate((el) => el.scrollTop)).toBe(at);

  await page.keyboard.press("ArrowDown");
  await expect(finder.getByRole("button", { name: /^AGG/ })).toBeFocused();

  await search(finder).fill("nothing like it");
  await expect(finder.getByText(t("baskets.finder.none"))).toBeVisible();
  await same();
  await finder.getByRole("button", { name: t("baskets.finder.searchAll") }).click();
  await expect(kind(finder, "all")).toHaveAttribute("aria-current", "true");
  await finder.getByRole("button", { name: t("baskets.finder.clearSearch") }).click();
  await expect(search(finder)).toBeFocused();
  await expect(row(finder, "SPY")).toBeVisible();
  await same();
  await page.keyboard.press("Escape");
  await expect(finder).toBeHidden();
});

test("asset finder: filters narrow the whole list, count themselves and come off together; columns sort", async ({ page }) => {
  const finder = await openFinder(page);
  await kind(finder, "commodity").click();
  await expect(row(finder, "XAUt")).toBeVisible();

  await finder.getByRole("button", { name: t("filterBar.button") }).click();
  const panel = page.getByRole("dialog", { name: t("filterBar.button") });
  await panel.getByRole("checkbox", { name: /^BNB Chain/ }).click();
  await panel.getByRole("checkbox", { name: /^Ethereum/ }).click();
  await expect(panel.getByRole("button", { name: tPlural("baskets.finder.filters.show", 2) })).toBeVisible();
  await panel.getByRole("checkbox", { name: t("baskets.finder.filters.buyable") }).click();
  await panel.getByRole("button", { name: tPlural("baskets.finder.filters.show", 1) }).click();
  expect(await tickers(finder)).toEqual(["XAUm"]);
  await finder.getByRole("button", { name: t("filterBar.buttonActive", { count: 2 }) }).click();
  await panel.getByRole("button", { name: t("filterBar.reset") }).click();
  await page.keyboard.press("Escape");
  await expect(row(finder, "PALL")).toBeVisible();

  const head = finder.getByRole("columnheader", { name: t("baskets.finder.col.cost") });
  await head.getByRole("button", { name: t("baskets.finder.col.cost"), exact: true }).click();
  await expect(head).toHaveAttribute("aria-sort", "ascending");
  // What isn't measured is last, not cheapest.
  await expect.poll(async () => [(await tickers(finder))[0], (await tickers(finder)).at(-1)]).toEqual(["PAXG", "GLTR"]);
  await head.getByRole("button", { name: t("baskets.finder.col.cost"), exact: true }).click();
  await expect.poll(async () => (await tickers(finder))[0]).toBe("XAUt");
});

test("asset finder: a list that didn't answer says so, never that nothing was found, and offers to try again", async ({ page }) => {
  const finder = await openFinder(page, "lists-error,catalog-error");
  await expect(finder.getByRole("alert")).toContainText(t("common.couldNotLoad"));
  await expect(finder.getByRole("button", { name: t("common.tryAgain") })).toBeVisible();
  await search(finder).fill("NVDA");
  await expect(finder.getByRole("alert")).toContainText(t("common.couldNotLoad"));
  await expect(finder.getByText(t("baskets.finder.none"))).toHaveCount(0);
});

test("asset finder: a long list is read as it is scrolled", async ({ page }) => {
  const finder = await openFinder(page, "bulk");
  await kind(finder, "crypto").click();
  await expect.poll(async () => (await tickers(finder)).length).toBe(50);
  await finder.getByRole("table").evaluate((el) => el.scrollTo(0, el.scrollHeight));
  await expect.poll(async () => (await tickers(finder)).length).toBe(100);
});

test("asset finder on a phone: the whole screen, categories from the title, nothing sideways", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  const finder = await openFinder(page);
  expect(await finder.boundingBox()).toEqual({ x: 0, y: 0, width: 360, height: 740 });
  await finder.getByRole("button", { name: new RegExp(`^${t("baskets.finder.kind")}`) }).click();
  const menu = page.getByRole("navigation", { name: t("baskets.finder.kind") });
  await menu.getByRole("button", { name: t("baskets.finder.kinds.etf"), exact: true }).click();
  await menu.getByRole("button", { name: t("baskets.finder.themes.regions") }).click();
  await expect(menu).toBeHidden();
  await expect.poll(() => tickers(finder)).toEqual(["EWJ", "EWT"]);
  await expect(row(finder, "EWT")).toContainText("BNB Chain · bStocks");
  expect(await finder.getByRole("table").evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
});
