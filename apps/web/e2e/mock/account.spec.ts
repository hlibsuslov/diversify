import { expectCurrentPage, openAccountMenu, openAccountPage } from "../support/app.ts";
import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

test("account menu: the bar says the mode in words and grows by one line, the emergency stop at its end", async ({ page }) => {
  await page.goto("/");
  await expectCurrentPage(page, "home");
  // The word itself is on the screen; the name says it in full.
  const trigger = page.getByRole("button", { name: new RegExp(t("account.state.paper")) });
  await expect(trigger).toHaveText(t("mode.paperTag"));
  const menu = await openAccountMenu(page);
  await expect(menu.getByRole("menuitem", { name: t("mode.paperLabel") })).toHaveAttribute("href", "/settings/trading#trading-mode");
  const lock = menu.getByRole("menuitem", { name: t("account.lockVault"), exact: true });
  const signOut = menu.getByRole("menuitem", { name: t("account.signOut"), exact: true });
  const stop = menu.getByRole("menuitem", { name: t("killSwitch.stopTitle"), exact: true });
  await expect(lock).toHaveAccessibleDescription(t("account.lockEffect"));
  await expect(signOut).toHaveAccessibleDescription(t("account.signOutEffect"));
  await expect(stop).toHaveAccessibleDescription(t("account.stopEffect"));
  // It is under the bar, as wide as the bar, and nobody's address is in it.
  const bar = (await page.locator("header").first().boundingBox())!;
  const box = (await menu.boundingBox())!;
  expect(Math.abs(box.y - (bar.y + bar.height))).toBeLessThanOrEqual(1);
  expect([box.x, box.width]).toEqual([bar.x, bar.width]);
  await expect(menu).not.toContainText("0x");
  const [signOutBox, lockBox, stopBox] = [(await signOut.boundingBox())!, (await lock.boundingBox())!, (await stop.boundingBox())!];
  expect(new Set([signOutBox.y, lockBox.y, stopBox.y]).size, "one line").toBe(1);
  expect(signOutBox.x).toBeLessThan(lockBox.x);
  expect(lockBox.x).toBeLessThan(stopBox.x);
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(trigger).toBeFocused();
});

test("account menu: the arrows lead along the line, both ways and around", async ({ page }) => {
  await page.goto("/");
  await expectCurrentPage(page, "home");
  await page.getByRole("button", { name: new RegExp(t("account.state.paper")) }).press("ArrowDown");
  const menu = page.getByRole("menu");
  const mode = menu.getByRole("menuitem", { name: t("mode.paperLabel") });
  const stop = menu.getByRole("menuitem", { name: t("killSwitch.stopTitle"), exact: true });
  await expect(mode).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(menu.getByRole("menuitem", { name: t("account.profile"), exact: true })).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  await expect(stop).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(mode).toBeFocused();
  await page.keyboard.press("End");
  await expect(stop).toBeFocused();
});

test("account menu: live, stopped and a phrase not written down are said in words", async ({ page }) => {
  await page.goto("/?mock=live,unbacked");
  const word = page.getByRole("banner").getByRole("button").last();
  await expect(word).toHaveText(t("mode.liveTag"));
  const menu = await openAccountMenu(page);
  await menu.getByRole("menuitem", { name: t("account.backUpPhrase") }).click();
  await expect(page.getByRole("dialog")).toBeVisible();

  await page.goto("/?mock=kill");
  await expect(word).toHaveText(t("account.stoppedTag"));
  // The mode is still said, inside.
  await expect((await openAccountMenu(page)).getByRole("menuitem", { name: t("mode.paperLabel") })).toBeVisible();
});

test("account menu on a phone: one word per line, each a full target", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto("/");
  const menu = await openAccountMenu(page);
  let below = 0;
  for (const item of await menu.getByRole("menuitem").all()) {
    const box = (await item.boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(box.y).toBeGreaterThanOrEqual(below);
    below = box.y + box.height;
  }
  await expect(menu.getByRole("menuitem").last()).toHaveAccessibleName(t("killSwitch.stopTitle"));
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
