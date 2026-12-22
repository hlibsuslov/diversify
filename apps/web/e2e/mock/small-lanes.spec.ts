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
  await expect(row("BNB Chain")).toContainText(t("strategies.wait.feeWhy", { usd: "$3.00", cost: "$0.03", costPct: "0.96%", pct: "0.5%" }));
  await fits(dialog);
});

test("a pot too small to buy says what to send and where, once its chain can pay the fees", async ({ page }) => {
  const line = t("strategies.wait.topUp", { amount: "16.17", coin: "USDC", chain: "BNB Chain" });
  const dialog = await open(page, "small,gas");
  const bsc = dialog.getByRole("listitem").filter({ has: page.getByText("BNB Chain", { exact: true }) });
  await expect(bsc.getByText(line)).toBeVisible();
  await expect(bsc.getByRole("button", { name: t("explorer.copyAddress"), exact: true })).toHaveCount(1);
  await fits(dialog);

  // Without BNB the deposit would buy nothing: only the fee coin is asked for.
  const empty = await open(page, "small");
  await expect(empty.getByText(t("strategies.lanes.gas", { symbol: "BNB", amount: "0.005" }))).toBeVisible();
  await expect(empty.getByText(line)).toHaveCount(0);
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

test("a sum the fee limit holds says why and offers the three ways out", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto("/strategies?mock=small");
  await page.getByRole("button", { name: "Gold and Visa across chains", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Gold and Visa across chains" });
  await expect(dialog.getByText(t("strategies.wait.feeWhy", { usd: "$3.00", cost: "$0.03", costPct: "0.96%", pct: "0.5%" }))).toBeVisible();
  await expect(dialog.getByRole("button", { name: t("strategies.feeWait.send", { chain: "BNB Chain" }) })).toBeVisible();
  await expect(dialog.getByRole("button", { name: t("strategies.feeWait.spend", { chain: "Solana" }) })).toBeVisible();
  await dialog.getByRole("link", { name: t("strategies.feeWait.raise", { pct: "1.0%" }) }).press("Enter");
  const field = page.locator("#cc-fee");
  await expect(field).toBeFocused();
  await expect(field).toBeInViewport();
  await expect(field).toHaveValue("1");
  await expect(page.getByText(t("settings.crossChain.maxFeeFor", { pct: "1.0%", usd: "$3.00" }))).toBeVisible();
});
