import { expectCurrentPage, goTo, mainNav, type PageName } from "../support/app.ts";
import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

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
