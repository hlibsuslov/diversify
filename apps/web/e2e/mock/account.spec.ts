import { expectCurrentPage, goTo, openAccountMenu, openAccountPage } from "../support/app.ts";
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
  // Each of the three actions people mix up carries its own one-line effect.
  await expect(menu.getByRole("menuitem", { name: t("killSwitch.stopTitle"), exact: true })).toHaveAccessibleDescription(t("account.stopEffect"));
  await expect(menu.getByRole("menuitem", { name: t("account.lockVault"), exact: true })).toHaveAccessibleDescription(t("account.lockEffect"));
  await expect(menu.getByRole("menuitem", { name: t("account.signOut"), exact: true })).toHaveAccessibleDescription(t("account.signOutEffect"));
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

test("account menu: one tap switches the language, and the menu stays open in the new one", async ({ page }) => {
  await page.goto("/");
  await expectCurrentPage(page, "home");
  const menu = await openAccountMenu(page);
  await menu.getByRole("menuitem", { name: t("account.switchLanguage", { name: "Українська" }) }).click();
  await expect(page.locator("html")).toHaveAttribute("lang", "uk");
  await expect(menu).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: t("account.signOut", undefined, "uk"), exact: true })).toBeVisible();
  // The same row now leads back.
  await menu.getByRole("menuitem", { name: t("account.switchLanguage", { name: "English" }, "uk") }).click();
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await page.keyboard.press("Escape");
  await expectCurrentPage(page, "home");
});

test("account menu: theme in one tap, kept after navigation and on the account page", async ({ page }) => {
  await page.goto("/");
  await expectCurrentPage(page, "home");
  const menu = await openAccountMenu(page);
  const theme = menu.getByRole("group", { name: t("theme.title") });
  await theme.getByRole("menuitemradio", { name: t("theme.dark") }).click();
  await expect(page.locator("html")).toHaveClass(/\bdark\b/);
  await expect(theme.getByRole("menuitemradio", { name: t("theme.dark") })).toHaveAttribute("aria-checked", "true");
  await theme.getByRole("menuitemradio", { name: t("theme.light") }).click();
  await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);
  await page.keyboard.press("Escape");

  await goTo(page, "wallets");
  await openAccountPage(page);
  await expect(
    page
      .getByRole("main")
      .getByRole("radiogroup", { name: t("theme.title") })
      .getByRole("radio", { name: t("theme.light") }),
  ).toHaveAttribute("aria-checked", "true");
});

test("account menu: lock, emergency stop and sign out each do their own thing", async ({ page }) => {
  await page.goto("/");
  await expectCurrentPage(page, "home");
  const banner = page.getByRole("alert").filter({ has: page.getByText(t("killSwitch.bannerTitle"), { exact: true }) });

  await test.step("emergency stop only asks: closing the question changes nothing", async () => {
    const menu = await openAccountMenu(page);
    await menu.getByRole("menuitem", { name: t("killSwitch.stopTitle"), exact: true }).click();
    const dialog = page.getByRole("alertdialog", { name: t("killSwitch.stopTitle") });
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(banner).toBeHidden();
    await expectCurrentPage(page, "home");
  });

  await test.step("lock seals the keys at once: the unlock screen, and trading is not stopped", async () => {
    const menu = await openAccountMenu(page);
    await menu.getByRole("menuitem", { name: t("account.lockVault"), exact: true }).click();
    await expect(page.getByRole("heading", { name: t("auth.vault.unlockTitle") })).toBeVisible();
    await expect(page.getByText(t("account.vaultLocked"))).toBeVisible();
    await page.getByLabel(t("auth.vault.masterPassword"), { exact: true }).fill("Correct-Horse-Battery-9");
    await page.getByRole("button", { name: t("auth.vault.unlock"), exact: true }).click();
    await expectCurrentPage(page, "home");
    await expect(banner).toBeHidden();
  });

  await test.step("sign out ends this session at once and lands on sign-in", async () => {
    const menu = await openAccountMenu(page);
    await menu.getByRole("menuitem", { name: t("account.signOut"), exact: true }).click();
    await expect(page.getByRole("heading", { level: 1, name: t("auth.signIn.title") })).toBeVisible();
    await expect(page.getByText(t("account.signedOut"))).toBeVisible();
  });
});

test("account menu: sign out with unsaved settings asks first", async ({ page }) => {
  await page.goto("/settings/advanced");
  const field = page.locator("#confirmations").getByRole("textbox", { name: t("settings.form.confirmationsFor", { chain: "Ethereum" }) });
  await field.fill("7");
  await expect(page.getByRole("region", { name: t("settings.form.unsaved") })).toBeVisible();
  const menu = await openAccountMenu(page);
  await menu.getByRole("menuitem", { name: t("account.signOut"), exact: true }).click();
  const dialog = page.getByRole("alertdialog", { name: t("account.signOutUnsaved") });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: t("settings.save.stay") }).click();
  await expect(dialog).toBeHidden();
  await expect(field).toHaveValue("7");
});
