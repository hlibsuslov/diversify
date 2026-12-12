import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

// Failed buys get one line at the top of Home. Looking at them (or closing the line) marks them seen, so the line goes
// away until a new buy fails.

test("failed buys: a line at the top of Home that goes away once seen", async ({ page }) => {
  await page.goto("/");
  const review = page.getByRole("link", { name: t("home.attention.review") });
  await expect(review).toBeVisible();
  await review.click();
  await expect(page).toHaveURL(/\/activity\?type=failed$/);

  await page.getByRole("link", { name: t("nav.home"), exact: true }).click();
  await expect(page.getByRole("definition").first()).toBeVisible();
  await expect(review).toHaveCount(0);
});
