import { basketRow, pickToken } from "../support/basket.ts";
import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

// Issue #48, phase 2: a basket stock offers the same share from other issuers on its chain as fallbacks, one click each.
// NVIDIA is in the mock catalog on BNB Chain from xStocks, Ondo and bStocks.

test("a stock row offers the same share from other issuers as fallbacks, and one click adds it", async ({ page }) => {
  await page.goto("/strategies/baskets");
  await page
    .getByRole("button", { name: t("baskets.page.newBasket") })
    .first()
    .click();
  const dialog = page.getByRole("dialog", { name: t("baskets.dialog.newTitle") });
  await dialog.getByRole("combobox", { name: t("baskets.dialog.chain") }).click();
  await page.getByRole("option", { name: "BNB Chain" }).click();
  const row = basketRow(dialog, 1);
  await pickToken(page, row, "NVDAx");

  const addOndo = row.getByRole("button", { name: t("baskets.dialog.addFallback", { symbol: "NVDAon", issuer: "Ondo", name: "NVDAx" }) });
  await expect(addOndo).toBeVisible();
  await expect(row.getByRole("button", { name: t("baskets.dialog.addFallback", { symbol: "NVDAb", issuer: "bStocks", name: "NVDAx" }) })).toBeVisible();

  await addOndo.click();
  // Listed now: shown as the row's alternative, removable, and no longer offered.
  await expect(row.getByRole("button", { name: t("baskets.dialog.removeAlternative", { name: "NVDAon" }) })).toBeVisible();
  await expect(addOndo).toHaveCount(0);
});
