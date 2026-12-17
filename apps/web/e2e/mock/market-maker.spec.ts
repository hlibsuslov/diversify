import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

// Issue #48, phase 4: a stock with a thin pool that a market maker (RFQ) fills is not shown as a thin market. Vx on Solana has a
// $721 pool, and its last check found JupiterZ filling it.

test("the token catalog shows a market maker next to a thin pool, and does not warn about it", async ({ page }) => {
  await page.goto("/strategies/tokens?q=Visa");
  const vx = page
    .getByRole("row")
    .filter({ has: page.getByRole("button", { name: new RegExp(`^${t("tokens.table.open", { symbol: "Vx", name: "" }).trim()}`) }) });
  await expect(vx).toHaveCount(1);
  const cell = vx.getByText(t("tokens.table.rfq"), { exact: true });
  await expect(cell).toBeVisible();
  await expect(cell.locator("..")).toHaveAttribute("title", t("tokens.table.rfqHint"));
  await expect(cell.locator("..")).not.toHaveClass(/text-warning/);
});
