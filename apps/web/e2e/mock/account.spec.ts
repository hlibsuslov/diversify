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
  const lock = menu.getByRole("menuitem", { name: t("account.lockVault"), exact: true });
  const signOut = menu.getByRole("menuitem", { name: t("account.signOut"), exact: true });
  const stop = menu.getByRole("menuitem", { name: t("killSwitch.stopTitle"), exact: true });
  await expect(lock).toHaveAccessibleDescription(t("account.lockEffect"));
  await expect(signOut).toHaveAccessibleDescription(t("account.signOutEffect"));
  await expect(stop).toHaveAccessibleDescription(t("account.stopEffect"));
  await lock.hover();
  const lockBox = (await lock.boundingBox())!;
  const signOutBox = (await signOut.boundingBox())!;
  const stopBox = (await stop.boundingBox())!;
  expect([signOutBox.y, stopBox.y]).toEqual([lockBox.y, lockBox.y]);
  expect(lockBox.x).toBeLessThan(signOutBox.x);
  expect(signOutBox.x).toBeLessThan(stopBox.x);
  await page.keyboard.press("End");
  await expect(stop).toBeFocused();
  expect(await stop.boundingBox()).toEqual(stopBox);
  for (const [action, box] of [
    [lock, lockBox],
    [signOut, signOutBox],
    [stop, stopBox],
  ] as const) {
    await action.hover();
    expect(await action.boundingBox()).toEqual(box);
  }
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(trigger).toBeFocused();
});

test("account menu: the keyboard copy action copies the full address and leaves the menu open", async ({ context, page }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/");
  await expectCurrentPage(page, "home");
  const trigger = page.getByRole("button", { name: new RegExp(t("account.state.paper")) });
  const accountLabel = await trigger.getAttribute("aria-label");
  await trigger.press("ArrowDown");
  const menu = page.getByRole("menu");
  const copy = menu.getByRole("menuitem", { name: t("account.copyAddress"), exact: true });
  await expect(copy).toBeFocused();
  await copy.press("Enter");
  await expect(menu.getByRole("menuitem", { name: t("common.copied") })).toBeVisible();
  await expect(menu).toBeVisible();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toMatch(/^0x[0-9a-f]{40}$/i);
  expect(accountLabel).toContain(copied);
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
  // The trading mode and the vault have pages of their own; Account doesn't repeat them.
  await expect(main.getByText(t("account.state.paper"))).toHaveCount(0);
  await expect(main.getByRole("button", { name: t("account.lockVault") })).toHaveCount(0);
  await expect(main.getByRole("radiogroup", { name: t("theme.title") }).getByRole("radio", { name: t("theme.system") })).toBeVisible();

  await page.goBack();
  await expectCurrentPage(page, "wallets");
  await page.goForward();
  await expect(page).toHaveURL(/\/settings\/account$/);
});

test("account page: a direct link works", async ({ page }) => {
  await page.goto("/settings/account");
  await expect(page.getByRole("heading", { level: 1, name: t("settings.nav.account") })).toBeVisible();
});

test("account menu: each language segment selects its language and keeps the menu open", async ({ page }) => {
  await page.goto("/");
  await expectCurrentPage(page, "home");
  const menu = await openAccountMenu(page);
  const english = menu.getByRole("menuitemradio", { name: "English" });
  const ukrainian = menu.getByRole("menuitemradio", { name: "Українська" });
  await expect(english).toHaveAttribute("aria-checked", "true");
  await english.click();
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await ukrainian.click();
  await expect(page.locator("html")).toHaveAttribute("lang", "uk");
  await expect(menu).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: t("account.signOut", undefined, "uk"), exact: true })).toBeVisible();
  await expect(ukrainian).toHaveAttribute("aria-checked", "true");
  await ukrainian.press("ArrowUp");
  await expect(english).toBeFocused();
  await english.press("Enter");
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
  await page.goto("/settings/deposits");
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
