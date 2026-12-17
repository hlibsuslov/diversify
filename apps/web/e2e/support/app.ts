import { expect, type Locator, type Page } from "@playwright/test";
import type { Locale } from "../../src/lib/i18n/core.ts";
import { t, tPattern } from "./i18n.ts";

export type PageName = "home" | "strategies" | "wallets" | "activity" | "settings";

/** Opens the account menu in the top bar and returns it. */
export async function openAccountMenu(page: Page, locale: Locale = "en"): Promise<Locator> {
  await page.getByRole("button", { name: tPattern("account.menuLabel", locale) }).click();
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  return menu;
}

/** Opens the account page (theme, language, sign-in wallets) from the account menu and waits for its heading. */
export async function openAccountPage(page: Page, locale: Locale = "en"): Promise<void> {
  const menu = await openAccountMenu(page, locale);
  await menu.getByRole("menuitem", { name: t("account.profile", undefined, locale) }).click();
  await expect(page).toHaveURL(/\/settings\/account$/);
  await expect(page.getByRole("heading", { level: 1, name: t("settings.nav.account", undefined, locale) })).toBeVisible();
}

/** The main navigation: in the top bar on wide screens, at the bottom on phones. */
export function mainNav(page: Page, locale: Locale = "en"): Locator {
  return page.getByRole("navigation", { name: t("nav.main", undefined, locale) }).filter({ visible: true });
}

/** Opens a page from the main navigation and waits until it is the current one. */
export async function goTo(page: Page, name: PageName, locale: Locale = "en"): Promise<void> {
  await mainNav(page, locale)
    .getByRole("link", { name: t(`nav.${name}`, undefined, locale) })
    .click();
  await expectCurrentPage(page, name, locale);
}

/** Waits until `name` is the current page of the main navigation. */
export async function expectCurrentPage(page: Page, name: PageName, locale: Locale = "en"): Promise<void> {
  await expect(mainNav(page, locale).getByRole("link", { name: t(`nav.${name}`, undefined, locale) })).toHaveAttribute("aria-current", "page");
}
