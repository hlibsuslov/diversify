import { MAX_BASKET_ITEMS } from "@diversify/shared";
import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

// Runs in the "mobile" project. A full basket on a phone, at the narrowest width the panel is looked at (360 px).
test.use({ viewport: { width: 360, height: 780 } });

const sideways = () => document.documentElement.scrollWidth - document.documentElement.clientWidth;

test("phone: a full basket's list and editor fit the width, with the total and Save in reach", async ({ page }) => {
  await page.goto("/strategies/baskets?mock=baskets,wide");
  const name = `Wide · ${MAX_BASKET_ITEMS}`;
  await page.getByRole("button", { name, exact: true }).click();
  await expect(page.getByRole("table").first()).toBeVisible();
  expect(await page.evaluate(sideways), "the opened row scrolls the page sideways").toBeLessThanOrEqual(0);

  await page.getByRole("button", { name: t("baskets.card.edit", { name }) }).click();
  const dialog = page.getByRole("dialog", { name: t("baskets.dialog.editTitle") });
  const last = dialog.getByLabel(t("baskets.dialog.rowWeightPercent", { n: MAX_BASKET_ITEMS }), { exact: true });
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport();
  await expect(dialog.getByTestId("basket-total")).toContainText("100%");
  await expect(dialog.getByTestId("basket-total")).toBeInViewport();
  await expect(dialog.getByRole("button", { name: t("baskets.dialog.save") })).toBeInViewport();
  expect(await page.evaluate(sideways), "the editor scrolls the page sideways").toBeLessThanOrEqual(0);
  // No row of the editor is wider than the screen.
  const wider = await dialog.getByRole("listitem").evaluateAll((rows) => rows.filter((r) => r.getBoundingClientRect().right > window.innerWidth + 1).length);
  expect(wider).toBe(0);
});
