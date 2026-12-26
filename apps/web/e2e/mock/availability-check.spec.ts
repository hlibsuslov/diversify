import type { Page } from "@playwright/test";
import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

// Whether a token can be bought is asked one token at a time, by a person: in its row, or in its details for every size.

const row = (page: Page, symbol: string) =>
  page.getByRole("row").filter({ has: page.getByRole("button", { name: new RegExp(`^${t("tokens.table.open", { symbol, name: "" }).trim()}`) }) });
const cell = (page: Page, symbol: string) =>
  row(page, symbol)
    .first()
    .getByRole("button", { name: new RegExp(`^${symbol}: .*${t("tokens.availability.checkNow")}$`) });
const notChecked = t("tokens.availability.state.not_checked");
/** In a row, a token never checked shows what pressing does. */
const offered = t("tokens.availability.checkNow");

test("a row's availability is checked by pressing it, in place, and pointing at it checks nothing", async ({ page }) => {
  await page.goto("/strategies/tokens");
  const weth = cell(page, "WETH");
  await expect(weth).toHaveText(offered);

  await weth.hover();
  await expect(page.getByRole("tooltip")).toContainText(t("tokens.availability.neverChecked"));
  await expect(weth).toHaveText(offered);

  const size = async () => row(page, "WETH").first().boundingBox();
  const before = await size();
  await weth.click();
  await expect(weth).toHaveText(t("tokens.availability.pending.running"));
  expect(await size()).toEqual(before);
  await expect(weth).toHaveText(t("tokens.availability.state.available_now"));
  expect(await size()).toEqual(before);
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await test.step("by keyboard, which keeps its place in the list", async () => {
    const wbnb = cell(page, "WBNB");
    await wbnb.focus();
    await page.keyboard.press("Enter");
    await expect(wbnb).toHaveText(t("tokens.availability.state.available_now"));
    await expect(wbnb).toBeFocused();
  });
});

test("a check that can't be answered says why, and one that waits for a buy says that", async ({ page }) => {
  await page.goto("/strategies/tokens?mock=budget");
  await cell(page, "WETH").click();
  await expect(page.getByText(t("tokens.availability.failed.title", { symbol: "WETH" }))).toBeVisible();
  await expect(cell(page, "WETH")).toHaveText(offered);

  await page.goto("/strategies/tokens?mock=buying");
  await cell(page, "WETH").click();
  await expect(cell(page, "WETH")).toHaveText(t("tokens.availability.pending.buys"));
  await expect(cell(page, "WETH")).toHaveText(t("tokens.availability.state.available_now"));
});

test("a token's details measure every size, each shown as it is answered", async ({ page }) => {
  await page.goto("/strategies/tokens");
  await row(page, "WETH")
    .first()
    .getByRole("button", { name: /^Open details/ })
    .click();
  const section = page.getByRole("dialog").getByRole("region", { name: t("tokens.table.availability") });
  await expect(section).toContainText(notChecked);
  await section.getByRole("button", { name: t("tokens.availability.measure") }).click();
  await expect(section).toContainText(t("tokens.availability.measured", { n: 1, of: 4 }));
  await expect(section.getByRole("row")).toHaveCount(1);
  await expect(section.getByRole("row")).toHaveCount(4);
  await expect(section).toContainText(t("tokens.availability.state.available_now"));
});
