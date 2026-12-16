import { expectCurrentPage, openAccountMenu, openAccountPage } from "../support/app.ts";
import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

test("account menu: compact, Escape gives focus back, the emergency stop is one click away", async ({ page }) => {
  await page.goto("/");
  await expectCurrentPage(page, "home");
  // The trigger says the trading state in words, not only with the dot.
  const trigger = page.getByRole("button", { name: new RegExp(t("account.state.paper")) });
  await expect(trigger).toBeVisible();
  const menu = await openAccountMenu(page);
  await expect(menu.getByRole("status", { name: new RegExp(t("account.liveOn")) })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: t("killSwitch.stopTitle") })).toBeVisible();
  // Appearance and language moved to the account page.
  await expect(menu.getByRole("radiogroup")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(trigger).toBeFocused();
});

test("account page: opens from the menu, has its own URL and Back returns", async ({ page }) => {
  await page.goto("/wallets");
  await expectCurrentPage(page, "wallets");
  await openAccountPage(page);
  await expectCurrentPage(page, "settings");
  await expect(page.getByRole("navigation", { name: t("settings.nav.label") }).getByRole("link", { name: t("settings.nav.account") })).toHaveAttribute(
    "aria-current",
    "page",
  );

  const main = page.getByRole("main");
  await expect(main.getByRole("heading", { name: t("account.signInWallets") })).toBeVisible();
  await expect(main.getByText(t("auth.wallets.thisSession"))).toBeVisible();
  await expect(main.getByRole("button", { name: t("account.copyAddress") })).toBeVisible();
  await expect(main.getByText(t("account.state.paper"))).toBeVisible();
  await expect(main.getByRole("radiogroup", { name: t("theme.title") }).getByRole("radio", { name: t("theme.system") })).toBeVisible();
  await expect(main.getByRole("link", { name: t("settings.account.openSecurity") })).toHaveAttribute("href", "/wallets/security");

  await page.goBack();
  await expectCurrentPage(page, "wallets");
  await page.goForward();
  await expect(page).toHaveURL(/\/settings\/account$/);
});

test("account page: a direct link works", async ({ page }) => {
  await page.goto("/settings/account");
  await expect(page.getByRole("heading", { level: 1, name: t("settings.nav.account") })).toBeVisible();
});
