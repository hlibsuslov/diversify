import type { Page } from "@playwright/test";
import { expectCurrentPage, goTo, openAccountMenu } from "../support/app.ts";
import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

const PAGES = ["home", "strategies", "wallets", "activity", "settings"] as const;

/** The banner under the top bar; other alerts (held executions on Home) mention the stop too, so match its title. */
const killBanner = (page: Page) => page.getByRole("alert").filter({ has: page.getByText(t("killSwitch.bannerTitle"), { exact: true }) });

test("kill switch: on shows the banner on every page, off removes it", async ({ page }) => {
  await page.goto("/");
  await expectCurrentPage(page, "home");
  const banner = killBanner(page);
  await expect(banner).toBeHidden();

  await test.step("turn it on from the account menu", async () => {
    const menu = await openAccountMenu(page);
    await menu.getByRole("menuitem", { name: t("killSwitch.stopTitle") }).click();
    const dialog = page.getByRole("alertdialog", { name: t("killSwitch.stopTitle") });
    await dialog.getByLabel(t("killSwitch.reasonLabel")).fill("e2e test");
    await dialog.getByRole("button", { name: t("killSwitch.stopConfirm") }).click();
    await expect(dialog).toBeHidden();
  });

  await test.step("every page shows it", async () => {
    for (const name of PAGES) {
      await goTo(page, name);
      await expect(banner).toBeVisible();
    }
    const menu = await openAccountMenu(page);
    await expect(menu.getByRole("menuitem", { name: t("killSwitch.resume") })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
  });

  await test.step("turn it off from the banner", async () => {
    await banner.getByRole("button", { name: t("killSwitch.resume") }).click();
    const dialog = page.getByRole("alertdialog", { name: t("killSwitch.resumeTitle") });
    await dialog.getByRole("button", { name: t("killSwitch.resumeConfirm") }).click();
    await expect(dialog).toBeHidden();
    await expect(banner).toBeHidden();
    await goTo(page, "home");
    await expect(banner).toBeHidden();
    const menu = await openAccountMenu(page);
    await expect(menu.getByRole("menuitem", { name: t("killSwitch.stopTitle") })).toBeVisible();
  });
});

test("kill switch: ?mock=kill starts with it on", async ({ page }) => {
  await page.goto("/strategies?mock=kill");
  await expectCurrentPage(page, "strategies");
  await expect(killBanner(page)).toBeVisible();
});
