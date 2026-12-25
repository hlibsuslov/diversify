import { MAX_BASKET_ITEMS } from "@diversify/shared";
import { removeRow } from "../support/basket.ts";
import { expect, test } from "../support/fixtures.ts";
import { t, tPlural } from "../support/i18n.ts";

// A full basket (?mock=baskets,wide: 60 tokens over Solana, BNB Smart Chain and Ethereum) in the editor: the list is long, the
// total and the toolbar stay in sight, nothing more can be added, and a row taken out leaves a basket that still adds up and saves.

test("a full basket is edited: 60 rows, the total at 100%, no room, and one fewer saves", async ({ page }) => {
  await page.goto("/strategies/baskets?mock=baskets,wide");
  const name = `Wide · ${MAX_BASKET_ITEMS}`;
  await page.getByRole("button", { name: t("baskets.card.edit", { name }) }).click();
  const dialog = page.getByRole("dialog", { name: t("baskets.dialog.editTitle") });
  const rail = dialog.getByRole("complementary", { name: t("baskets.editor.summaryLabel") });
  const total = rail.getByText(`${t("baskets.editor.total")} 100%`);
  const add = dialog.getByRole("button", { name: t("baskets.dialog.addToken") });

  await test.step("every row is listed and the basket says it is full", async () => {
    await expect(dialog.getByText(t("baskets.dialog.itemsOf", { count: MAX_BASKET_ITEMS, max: MAX_BASKET_ITEMS }))).toBeVisible();
    await expect(dialog.getByLabel(t("baskets.dialog.rowWeightPercent", { n: MAX_BASKET_ITEMS }), { exact: true })).toHaveValue("1.66");
    await expect(total).toBeVisible();
    await expect(dialog.getByText(t("baskets.dialog.full", { max: MAX_BASKET_ITEMS }))).toBeVisible();
    await expect(add).toBeDisabled();
    // 30 of them are on Solana and the mock has no Jupiter key: 25 swaps wait their turn, 2.1 s each.
    await expect(dialog.getByText(t("baskets.dialog.keylessSlow", { count: MAX_BASKET_ITEMS / 2, seconds: 53 }))).toBeVisible();
  });

  await test.step("the total and the ways to add stay in sight at the end of the list", async () => {
    const last = dialog.getByLabel(t("baskets.dialog.rowWeightPercent", { n: MAX_BASKET_ITEMS }), { exact: true });
    await expect(last).not.toBeInViewport();
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport();
    await expect(total).toBeInViewport();
    await expect(add).toBeInViewport();
  });

  await test.step("a row taken out makes room, and the rest still add up", async () => {
    await removeRow(dialog, "E12x", t("baskets.dialog.removeRow", { n: MAX_BASKET_ITEMS }));
    await expect(dialog.getByText(t("baskets.dialog.itemsOf", { count: MAX_BASKET_ITEMS - 1, max: MAX_BASKET_ITEMS }))).toBeVisible();
    await expect(total).toBeVisible();
    await expect(add).toBeEnabled();
  });

  await test.step("it saves", async () => {
    await dialog.getByRole("button", { name: t("baskets.dialog.save") }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText(tPlural("baskets.table.assets", MAX_BASKET_ITEMS - 1), { exact: false }).first()).toBeVisible();
  });
});
