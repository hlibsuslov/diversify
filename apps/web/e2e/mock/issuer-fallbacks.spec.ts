import { basketRow, openRow, pickToken } from "../support/basket.ts";
import { expect, test } from "../support/fixtures.ts";
import { t, tPlural } from "../support/i18n.ts";

// Issue #48, phase 2: a basket stock offers the same share from other issuers on its chain as fallbacks, one click each.
// NVIDIA is in the mock catalog on BNB Chain from xStocks, Ondo and bStocks.

test("a stock row offers the same share from other issuers as fallbacks, and one click adds it", async ({ page }) => {
  await page.goto("/strategies/baskets");
  await page
    .getByRole("button", { name: t("baskets.page.newBasket") })
    .first()
    .click();
  const dialog = page.getByRole("dialog", { name: t("baskets.dialog.newTitle") });
  await dialog.getByRole("radio", { name: "BNB Chain" }).click();
  const row = basketRow(dialog, 1);
  await pickToken(page, row, "NVDAx");
  // The fallbacks are in the row's details; the line says how many it has.
  await openRow(dialog, "NVDAx");

  const addOndo = row.getByRole("button", { name: t("baskets.dialog.addFallback", { symbol: "NVDAon", issuer: "Ondo", name: "NVDAx" }) });
  await expect(addOndo).toBeVisible();
  await expect(row.getByRole("button", { name: t("baskets.dialog.addFallback", { symbol: "NVDAb", issuer: "bStocks", name: "NVDAx" }) })).toBeVisible();

  await addOndo.click();
  // Listed now: shown as the row's alternative, removable, and no longer offered.
  await expect(row.getByRole("button", { name: t("baskets.dialog.removeAlternative", { name: "NVDAon" }) })).toBeVisible();
  await expect(addOndo).toHaveCount(0);
  // A narrow asset cell shows "+1" and keeps the words for screen readers.
  await expect(row.getByText(tPlural("baskets.editor.fallbacks", 1)).filter({ visible: true })).toHaveCount(1);
});
