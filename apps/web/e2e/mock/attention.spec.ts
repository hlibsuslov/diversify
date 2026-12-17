import { expect, test } from "../support/fixtures.ts";
import { t, tPlural } from "../support/i18n.ts";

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

test("Home alerts share a single divider and fit their actions on a narrow screen", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto("/");
  const failed = page.getByRole("region", { name: tPlural("home.attention.failed", 3) });
  const held = page.getByRole("region", { name: tPlural("home.held.title", 2) });
  await expect(failed).toBeVisible();
  await expect(held).toBeVisible();
  for (const row of [failed, held]) {
    await expect(row).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(row).toHaveCSS("border-left-width", "0px");
    expect(await row.evaluate((node) => node.scrollWidth - node.clientWidth)).toBe(0);
  }
  await expect(failed).toHaveCSS("border-top-width", "0px");
  await expect(held).toHaveCSS("border-top-width", "1px");
  await expect(held.getByRole("button", { name: t("home.held.releaseAll") })).toBeVisible();
});
