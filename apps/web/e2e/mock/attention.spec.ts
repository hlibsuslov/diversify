import { expect, test } from "../support/fixtures.ts";
import { openAccountMenu } from "../support/app.ts";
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

test("a temporary toast has its own surface without a border", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.addInitScript(() => localStorage.setItem("diversify-theme", "dark"));
  await page.goto("/");
  await page.getByRole("button", { name: t("home.held.cancelAll"), exact: true }).click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: t("home.held.cancelConfirm"), exact: true })
    .click();
  const toast = page.locator("[data-sonner-toast]").filter({ hasText: tPlural("home.held.cancelled", 2) });
  await expect(toast).toBeVisible();
  await expect(toast).toHaveCSS("border-top-width", "0px");
  const surfaces = await toast.evaluate((el) => ({
    toast: getComputedStyle(el).backgroundColor,
    page: getComputedStyle(document.body).backgroundColor,
  }));
  expect(surfaces.toast).not.toBe(surfaces.page);
  expect(surfaces.toast).not.toBe("rgba(0, 0, 0, 0)");
  await toast.getByRole("button", { name: "Close toast" }).click();
  await expect(toast).toBeHidden();
});

test("confirmation tones share the compact surface and keep keyboard cancellation", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  const release = page.getByRole("button", { name: t("home.held.releaseAll"), exact: true });
  await release.press("Enter");
  const dialog = page.getByRole("alertdialog");
  const cancel = dialog.getByRole("button", { name: t("common.cancel"), exact: true });
  await expect(dialog).toHaveAttribute("data-confirm-variant", "default");
  await expect(dialog).toHaveCSS("width", "400px");
  await expect(dialog).toHaveCSS("padding-top", "20px");
  await expect(dialog).toHaveCSS("border-radius", "12px");
  const actions = dialog.locator('[data-slot="confirm-actions"]');
  await expect(actions).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(actions).toHaveCSS("border-top-width", "0px");
  await expect(cancel).toBeFocused();
  await cancel.press("Escape");
  await expect(release).toBeFocused();

  await page.addInitScript(() => localStorage.setItem("diversify-theme", "dark"));
  await page.setViewportSize({ width: 360, height: 740 });
  await page.reload();
  const cancelAll = page.getByRole("button", { name: t("home.held.cancelAll"), exact: true });
  await cancelAll.click();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await expect(dialog).toHaveAttribute("data-confirm-variant", "warning");
  await expect(dialog.getByRole("button", { name: t("home.held.cancelConfirm") })).toBeInViewport();
  await expect(dialog.getByRole("button", { name: t("common.back"), exact: true })).toBeFocused();
  await page.keyboard.press("Escape");

  const menu = await openAccountMenu(page);
  await menu.getByRole("menuitem", { name: t("killSwitch.stopTitle") }).click();
  await expect(dialog).toHaveAttribute("data-confirm-variant", "destructive");
  await expect(dialog.getByRole("button", { name: t("killSwitch.stopConfirm") })).toBeInViewport();
  expect(await dialog.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
});
