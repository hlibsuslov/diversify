import { expectCurrentPage, goTo, openAccountPage } from "../support/app.ts";
import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";
import { untranslatedKeys } from "../support/untranslated.ts";
import { MOCK_WALLET } from "../support/mock.ts";
import { installWallet } from "../support/wallet.ts";

const PAGES = ["home", "strategies", "wallets", "activity", "settings"] as const;

test("Ukrainian: the main pages show no untranslated keys", async ({ page }) => {
  await page.goto("/");
  await expectCurrentPage(page, "home");
  await openAccountPage(page);
  await page
    .getByRole("radiogroup", { name: t("language.title") })
    .getByRole("radio", { name: "Українська" })
    .click();
  await expect(page.locator("html")).toHaveAttribute("lang", "uk");
  // The language changes in place: still the account page, now in Ukrainian and with nothing untranslated.
  await expect(page).toHaveURL(/\/settings\/account$/);
  await expect(page.getByRole("heading", { level: 1, name: t("settings.nav.account", undefined, "uk") })).toBeVisible();
  expect(await untranslatedKeys(page), "untranslated on the account page").toEqual([]);

  for (const name of PAGES) {
    await goTo(page, name, "uk");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    // Wait for the data: a page still loading shows only skeletons.
    await expect(page.locator("main [role=status]")).toHaveCount(0);
    expect(await untranslatedKeys(page), `untranslated on ${name}`).toEqual([]);
  }

  await goTo(page, "strategies", "uk");
  await page
    .getByRole("button", { name: t("home.brief.newStrategy", undefined, "uk") })
    .first()
    .click();
  await expect(page.getByRole("dialog", { name: t("strategies.dialog.newTitle", undefined, "uk") })).toBeVisible();
  expect(await untranslatedKeys(page), "untranslated in the new strategy window").toEqual([]);
});

test("Ukrainian: the first sign-in screen shows no untranslated keys", async ({ page }) => {
  await installWallet(page, MOCK_WALLET);
  await page.goto("/?mock=setup,vault-new,noseed");
  // One tap, named after the language it switches to.
  await page.getByRole("button", { name: t("account.switchLanguage", { name: "Українська" }) }).click();
  await expect(page.getByRole("heading", { name: t("auth.signIn.setupTitle", undefined, "uk") })).toBeVisible();
  await expect(page.getByRole("button", { name: t("account.switchLanguage", { name: "English" }, "uk") })).toBeVisible();
  expect(await untranslatedKeys(page)).toEqual([]);
  await page.getByRole("textbox", { name: t("auth.signIn.setupCode", undefined, "uk") }).fill("1A2B-3C4D-5E6F");
  await page.getByRole("button", { name: t("common.continue", undefined, "uk") }).click();
  await expect(page.getByRole("button", { name: MOCK_WALLET.name })).toBeVisible();
  expect(await untranslatedKeys(page)).toEqual([]);
});
