import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

// The baskets table, by keyboard: a row opens to its assets with what is wrong first, strategies are links, actions stay apart.

test.use({ viewport: { width: 1440, height: 900 } });

test("a basket's row opens to every asset, the one that can't be bought first", async ({ page }) => {
  await page.goto("/strategies/baskets?mock=baskets");
  const row = page.getByRole("button", { name: "Solana · 20 × 5%", exact: true });
  await expect(page.getByText(t("baskets.table.halted", { symbol: "PLTRx" }))).toBeVisible();
  await expect(row).toHaveAttribute("aria-expanded", "false");
  await row.press("Enter");
  await expect(row).toHaveAttribute("aria-expanded", "true");
  // Twenty assets: two tables side by side, the halted one at the top of the first.
  await expect(page.getByRole("table")).toHaveCount(2);
  await expect(page.getByRole("table").first().getByRole("row").nth(1)).toContainText("PLTRx");
  await row.press("Enter");
  await expect(page.getByRole("table")).toHaveCount(0);
});

test("a row's strategy is a link and its actions don't open the row", async ({ page }) => {
  await page.goto("/strategies/baskets?mock=baskets");
  await page.getByRole("button", { name: t("baskets.card.more", { name: "Парність" }) }).click();
  await expect(page.getByRole("menuitem", { name: t("common.duplicate") })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("table")).toHaveCount(0);
  await page.getByRole("link", { name: "Weekly pair" }).click();
  await expect(page.getByRole("dialog", { name: "Weekly pair" })).toBeVisible();
});
