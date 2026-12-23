import { expect, test } from "../support/fixtures.ts";
import { t, tPlural } from "../support/i18n.ts";

// The mock catalog has the gaps a real one has (dev/mock-data.ts withMarketGaps): tokens never fetched, tokens no source prices,
// hours-old figures, and ranked coins priced by CoinGecko for the asset. None of them is a bare blank.

test("the catalog never shows a bare blank: a stale value carries its age, a missing one says why", async ({ page }) => {
  await page.goto("/strategies/tokens?q=Orbit");
  const table = page.getByRole("table");
  await expect(table.locator('[data-figure="none"]').first()).toHaveAttribute("title", t("market.none"));
  await expect(table.locator('[data-figure="pending"]').first()).toHaveAttribute("title", t("market.pending"));
  const stale = table.locator('[data-figure="stale"]', { hasText: "· 3h" }).first();
  await expect(stale).toContainText("· 3h");
  await expect(stale).toHaveAttribute("title", /DexScreener · .*3h ago/);
});

test("a ranked coin's market cap is CoinGecko's for the asset, and its volume the DEX volume on its chain", async ({ page }) => {
  await page.goto("/strategies/tokens?q=LINK");
  const row = page.getByRole("row").filter({ hasText: "Chainlink" }).first();
  await expect(row.locator('[title*="CoinGecko"]').first()).toHaveAttribute("title", new RegExp(t("market.sameAsset")));
  await expect(row.locator('[title*="DexScreener"]').filter({ hasText: "$" }).first()).toBeVisible();
});

test("a stock shows the share's price and the company's market cap, or why there is none", async ({ page }) => {
  await page.goto("/strategies/tokens?q=TSLA");
  const table = page.getByRole("table");
  await expect(table.locator(`[title*="${t("market.sharePrice")}"]`).first()).toHaveText("$341.20");
  await expect(table.locator('[title^="SEC EDGAR"]').first()).toHaveText(/^\$[\d.]+B/);
  await page.goto("/strategies/tokens?q=Visa");
  await expect(table.locator('[data-figure="cap_unreported"]').first()).toHaveAttribute("title", t("market.cap_unreported"));
});

test("a wallet total says how many balances it leaves out for having no price", async ({ page }) => {
  await page.goto("/wallets");
  const unpriced = page.getByTestId("unpriced");
  await expect(unpriced).toHaveText(tPlural("market.unpriced", 1));
  await expect(unpriced).toHaveAttribute("title", t("market.unpricedHint"));
});

test("a token's DEX price that isn't trusted is not shown as one: the page says why, and what holdings count it at", async ({ page }) => {
  await page.goto("/strategies/tokens?q=TSLA&mock=false-price");
  await page.getByRole("table").getByText("TSLAx").first().click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("alert").filter({ hasText: t("prices.warning.unproven") })).toContainText("$2,725,688");
  await expect(dialog.getByText(t("prices.status.unproven"))).toBeVisible();
  await expect(dialog.getByText(t("prices.basis.share"))).toBeVisible();
  await expect(dialog.getByText(t("prices.quotes"))).toBeVisible();
});

test("a trusted price carries no warning", async ({ page }) => {
  await page.goto("/strategies/tokens?q=TSLA");
  await page.getByRole("table").getByText("TSLAx").first().click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText(t("prices.basis.market"))).toBeVisible();
  await expect(dialog.getByText(t("prices.warning.unproven"))).toHaveCount(0);
});
