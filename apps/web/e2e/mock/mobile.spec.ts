import { expectCurrentPage, goTo, mainNav, type PageName } from "../support/app.ts";
import { basketRow, pickerOption, tokenPicker } from "../support/basket.ts";
import { expect, test } from "../support/fixtures.ts";
import { t, tPlural } from "../support/i18n.ts";

// Runs in the "mobile" project (a phone viewport); the desktop project leaves this file out.
const PAGES: PageName[] = ["home", "strategies", "wallets"];

test("phone: the tab bar works and pages fit the screen width", async ({ page }) => {
  await page.goto("/");
  // On a phone the main navigation is the bar at the bottom of the screen.
  const nav = mainNav(page);
  await expect(nav).toBeVisible();
  await expect(nav.getByRole("link")).toHaveCount(5);
  const box = await nav.boundingBox();
  const viewport = page.viewportSize();
  expect(box && viewport && box.y + box.height).toBeCloseTo(viewport!.height, 0);

  for (const name of PAGES) {
    await goTo(page, name);
    await expect(page.getByRole("heading", { level: 1, name: t(`nav.${name}`) })).toBeVisible();
    await expect(page.locator("main [role=status]")).toHaveCount(0);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, `${name} scrolls sideways`).toBeLessThanOrEqual(0);
  }
  await expectCurrentPage(page, "wallets");
});

test("phone: the token picker is a sheet from the bottom of the screen", async ({ page }) => {
  await page.goto("/strategies/baskets");
  await page
    .getByRole("button", { name: t("baskets.page.newBasket") })
    .first()
    .click();
  const dialog = page.getByRole("dialog", { name: t("baskets.dialog.newTitle") });
  await dialog.getByRole("button", { name: t("baskets.dialog.addToken") }).click();
  const picker = tokenPicker(page);
  await expect(picker).toBeVisible();
  const viewport = page.viewportSize()!;
  // As wide as the screen and down to its bottom edge, once the opening animation is over.
  await expect
    .poll(async () => {
      const box = await picker.boundingBox();
      return box && [Math.round(box.x), Math.round(box.width), Math.round(box.y + box.height)];
    })
    .toEqual([0, viewport.width, viewport.height]);
  await picker.getByRole("combobox", { name: t("pickers.dialog.search") }).fill("link");
  await pickerOption(picker, "LINK").click();
  await picker.getByRole("button", { name: tPlural("pickers.dialog.add", 1) }).click();
  await expect(picker).toBeHidden();
  await expect(basketRow(dialog, 1).getByRole("combobox")).toContainText("LINK");
});
