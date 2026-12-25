import { MAX_BASKET_ITEMS } from "@diversify/shared";
import type { Page } from "@playwright/test";
import { setWeight } from "../support/basket.ts";
import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

// The server answers 120 placements a minute (routes-assets.ts). A full basket's editor asked one per row at once (60, and 30 more for
// the rows off the basket's chain), and all of them again for another batch size: the third round in a minute went unanswered (429).

/** Counts the page's placement requests from now on; returns a reader that also resets the count. */
async function countPlacements(page: Page): Promise<() => Promise<number>> {
  await page.evaluate(() => {
    const w = window as unknown as { __asked: number; fetch: typeof fetch };
    const inner = w.fetch;
    w.__asked = 0;
    w.fetch = (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/api/assets/placement")) w.__asked++;
      return inner(input, init);
    };
  });
  return async () => {
    // Longer than the rows' debounce (400 ms) and the mock's answer (360 ms).
    await page.waitForTimeout(1_500);
    return page.evaluate(() => {
      const w = window as unknown as { __asked: number };
      const n = w.__asked;
      w.__asked = 0;
      return n;
    });
  };
}

test("a full basket's editor asks placements only for the rows on screen, whatever changes", async ({ page }) => {
  await page.goto("/strategies/baskets?mock=baskets,wide");
  const edit = page.getByRole("button", { name: t("baskets.card.edit", { name: `Wide · ${MAX_BASKET_ITEMS}` }) });
  // The mock is in place once the list is: the counter wraps it.
  await expect(edit).toBeVisible();
  const asked = await countPlacements(page);
  await edit.click();
  const dialog = page.getByRole("dialog", { name: t("baskets.dialog.editTitle") });
  await expect(dialog.getByLabel(t("baskets.dialog.rowWeightPercent", { n: 1 }), { exact: true })).toBeVisible();

  const opened = await asked();
  expect(opened).toBeGreaterThan(0);
  expect(opened).toBeLessThanOrEqual(20);

  // One weight typed: one row's buy size changes (and it may bring a neighbour into sight).
  await setWeight(dialog, 1, "5");
  expect(await asked()).toBeLessThanOrEqual(3);

  // Another batch size: every row's buy size changes.
  await dialog.getByLabel(t("liquidity.batch.label")).fill("2500");
  expect(await asked()).toBeLessThanOrEqual(20);

  // The last row is asked about once it is looked at.
  await dialog.getByLabel(t("baskets.dialog.rowWeightPercent", { n: MAX_BASKET_ITEMS }), { exact: true }).scrollIntoViewIfNeeded();
  expect(await asked()).toBeGreaterThan(0);
});
