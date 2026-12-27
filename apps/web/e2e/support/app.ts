import { expect, type Locator, type Page } from "@playwright/test";
import type { Locale } from "../../src/lib/i18n/core.ts";
import type { StrategySettingsSection } from "../../src/features/strategies/strategy-sections.ts";
import { settingsPage, type SettingsPageId } from "../../src/features/settings/settings-map.ts";
import { t, tPattern } from "./i18n.ts";

export type PageName = "home" | "portfolio" | "strategies" | "wallets" | "activity" | "settings";

/** What glides open stands still: a press on a button in it before that can miss it. What never ends, such as a pulse, doesn't count. */
export async function stillness(moving: Locator): Promise<void> {
  const running = () =>
    moving.evaluate(
      (el) => el.getAnimations({ subtree: true }).filter((a) => a.playState === "running" && a.effect?.getComputedTiming().iterations !== Infinity).length,
    );
  await expect.poll(running).toBe(0);
}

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

/**
 * Opens Settings from the main navigation and then one of its pages from the sidebar (a wide screen). The mock keeps its
 * state in the page, so tests move through the app instead of loading an address.
 */
export async function goToSettingsPage(page: Page, id: SettingsPageId, locale: Locale = "en"): Promise<void> {
  await goTo(page, "settings", locale);
  const def = settingsPage(id);
  await page
    .getByRole("navigation", { name: t("settings.nav.label", undefined, locale) })
    .getByRole("link", { name: t(def.label, undefined, locale) })
    .click();
  await expect(page.getByRole("heading", { level: 1, name: t(def.label, undefined, locale) })).toBeVisible();
}

/** Waits until `name` is the current page of the main navigation. */
export async function expectCurrentPage(page: Page, name: PageName, locale: Locale = "en"): Promise<void> {
  await expect(mainNav(page, locale).getByRole("link", { name: t(`nav.${name}`, undefined, locale) })).toHaveAttribute("aria-current", "page");
}

/** Selects a section of the saved strategy editor on either desktop or mobile. */
export async function chooseStrategySection(dialog: Locator, section: StrategySettingsSection, locale: Locale = "en"): Promise<void> {
  const label = t("strategies.form.sections", undefined, locale);
  const mobile = dialog.getByRole("combobox", { name: label, exact: true });
  if (await mobile.isVisible()) {
    await mobile.selectOption(section);
  } else {
    await dialog.getByRole("navigation", { name: label }).locator(`button[value="${section}"]`).click();
  }
}

/** Creates a new strategy the way the window allows it: from its last step, Review. */
export async function createStrategy(dialog: Locator, locale: Locale = "en"): Promise<void> {
  await chooseStrategySection(dialog, "review", locale);
  await dialog.getByRole("button", { name: t("strategies.dialog.create", undefined, locale) }).click();
}
