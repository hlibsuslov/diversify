import { expect, test } from "../support/fixtures.ts";
import { openAccountMenu } from "../support/app.ts";
import { t } from "../support/i18n.ts";
import { untranslatedKeys } from "../support/untranslated.ts";

test("help: a settings link opens short steps, and Back returns to that page", async ({ page }) => {
  await page.goto("/settings/connections");
  const rpc = page.getByRole("region", { name: t("settings.connections.rpcTitle") });
  await rpc.getByRole("link", { name: t("help.howToGetIt") }).click();

  await expect(page).toHaveURL(/\/help\/rpc$/);
  await expect(page.getByRole("heading", { level: 1, name: t("help.topics.rpc.title") })).toBeVisible();
  await expect(page.getByRole("listitem").filter({ hasText: t("help.topics.rpc.s1") })).toBeVisible();
  await expect(page.getByRole("listitem").filter({ hasText: t("help.topics.rpc.s5") })).toBeVisible();
  expect(await untranslatedKeys(page)).toEqual([]);

  await page.getByRole("link", { name: t("common.back") }).click();
  await expect(page).toHaveURL(/\/settings\/connections$/);
  await expect(page.getByRole("heading", { level: 1, name: t("settings.shell.pages.connections") })).toBeVisible();
});

test("help: the service-key page lists the providers' own sites", async ({ page }) => {
  await page.goto("/settings/connections");
  const keys = page.getByRole("region", { name: t("settings.connections.keysTitle") });
  await keys.getByRole("link", { name: t("help.howToGetIt") }).click();
  await expect(page.getByRole("heading", { level: 1, name: t("help.topics.serviceKeys.title") })).toBeVisible();
  await expect(page.getByRole("link", { name: /portal\.jup\.ag/ })).toHaveAttribute("href", "https://portal.jup.ag");
});

test("help: the index from the account menu leads to every topic and back to where it was opened", async ({ page }) => {
  await page.goto("/wallets");
  const menu = await openAccountMenu(page);
  await menu.getByRole("menuitem", { name: t("help.title") }).click();
  await expect(page).toHaveURL(/\/help$/);
  await expect(page.getByRole("heading", { level: 1, name: t("help.title") })).toBeVisible();

  await page.getByRole("link", { name: new RegExp(t("help.topics.telegram.title")) }).click();
  await expect(page).toHaveURL(/\/help\/telegram$/);
  await expect(page.getByRole("link", { name: /@BotFather/ })).toHaveAttribute("href", "https://t.me/BotFather");

  await page.getByRole("link", { name: t("common.back") }).click();
  await expect(page).toHaveURL(/\/wallets$/);
});

test("help: an unknown topic shows the index, and a page opened directly goes back to its settings page", async ({ page }) => {
  await page.goto("/help/nothing-here");
  await expect(page.getByRole("heading", { level: 1, name: t("help.title") })).toBeVisible();
  await page.goto("/help/telegram");
  await page.getByRole("link", { name: t("common.back") }).click();
  await expect(page).toHaveURL(/\/settings\/notifications$/);
});
