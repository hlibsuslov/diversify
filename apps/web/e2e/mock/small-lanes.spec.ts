import type { Locator, Page } from "@playwright/test";
import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

// ?mock=small: a basket 70% on Solana, 30% on BNB Chain, buys of a few dollars, and no BNB for fees.

const LANES = "Gold and Visa across chains";

async function open(page: Page, flags = "small"): Promise<Locator> {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto(`/strategies?mock=${flags}`);
  await page.getByRole("button", { name: LANES, exact: true }).click();
  return page.getByRole("dialog", { name: LANES });
}

const fits = (dialog: Locator) => expect.poll(() => dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);

test("a chain without its fee coin says so on its row, with how much to add and the address", async ({ page }) => {
  const dialog = await open(page);
  const lanes = dialog.getByRole("region", { name: t("strategies.lanes.title") });
  const row = (chain: string) => lanes.getByRole("listitem").filter({ has: page.getByText(chain, { exact: true }) });
  await expect(row("BNB Chain")).toContainText(t("strategies.lanes.gas", { symbol: "BNB", amount: "0.005" }));
  await expect(row("BNB Chain").getByRole("button", { name: t("explorer.copyAddress") })).toBeVisible();
  await expect(row("Solana").getByRole("button", { name: t("explorer.copyAddress") })).toHaveCount(0);
  await expect(row("BNB Chain")).toContainText(t("strategies.lanes.waitingBelow", { have: "$3.00", need: "$5.80" }));
  await fits(dialog);
});

test("some of the coin but not enough is not said to be none", async ({ page }) => {
  const dialog = await open(page, "lowgas");
  const lanes = dialog.getByRole("region", { name: t("strategies.lanes.title") });
  const bsc = lanes.getByRole("listitem").filter({ has: page.getByText("BNB Chain", { exact: true }) });
  await expect(bsc).toContainText(t("strategies.lanes.gasLow", { symbol: "BNB", amount: "0.0049" }));
});

test("next buy preview: one closed row for each chain, which opens to the whole plan", async ({ page }) => {
  const dialog = await open(page);
  await dialog.getByRole("button", { name: t("strategies.overview.previewNext") }).click();
  const section = (chain: string) => dialog.getByRole("region", { name: t("strategies.preview.lane", { chain }) });
  const bsc = section("BNB Chain");
  await expect(bsc.locator("summary").first()).toContainText(t("strategies.preview.rowShort", { usd: "$4.60" }));
  await expect(section("Solana").locator("summary").first()).toContainText(t("strategies.preview.rowShort", { usd: "$1.50" }));
  const buys = bsc.getByRole("region", { name: t("strategies.preview.buys") });
  await expect(buys).toBeHidden();
  await bsc.locator("summary").first().focus();
  await page.keyboard.press("Enter");
  await expect(buys).toBeVisible();
  await fits(dialog);
});
