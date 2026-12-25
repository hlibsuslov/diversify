import { LIVE_CONFIRM_PHRASE } from "@diversify/shared";
import type { Page } from "@playwright/test";
import { expectCurrentPage, openAccountMenu } from "../support/app.ts";
import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

/** Asks for live mode the way the panel does, with an optional confirmation phrase; returns the HTTP status. */
async function requestLive(page: Page, confirmPhrase?: string): Promise<number> {
  return page.evaluate(async (phrase) => {
    const res = await fetch("/api/settings/trading-mode", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "live", ...(phrase !== undefined && { confirmPhrase: phrase }) }),
    });
    return res.status;
  }, confirmPhrase);
}

test("trading mode: live needs the confirmation phrase, then shows everywhere", async ({ page }) => {
  await page.goto("/settings/trading");
  await expectCurrentPage(page, "settings");
  const mode = page.getByRole("region", { name: t("settings.mode.title") });
  await expect(mode).toContainText(t("mode.paper"));

  await test.step("the API refuses live mode without the exact phrase", async () => {
    expect(await requestLive(page)).toBe(400);
    expect(await requestLive(page, LIVE_CONFIRM_PHRASE.toUpperCase())).toBe(400);
    await page.reload();
    await expect(mode).toContainText(t("mode.paper"));
    await expect(mode.getByRole("button", { name: t("settings.mode.backToPaper") })).toBeHidden();
  });

  await test.step("going live asks first, and cancelling sends nothing", async () => {
    await mode.getByRole("button", { name: t("settings.mode.enable") }).click();
    const dialog = page.getByRole("alertdialog", { name: t("settings.mode.liveConfirmTitle") });
    await expect(dialog).toContainText(t("mode.paper"));
    await expect(dialog).toContainText(t("mode.live"));
    await expect(dialog).toContainText(t("settings.mode.stopHint"));
    await dialog.getByRole("button", { name: t("common.cancel") }).click();
    await expect(dialog).toBeHidden();
    await expect(mode).toContainText(t("mode.paper"));
  });

  await test.step("confirming sends the phrase and goes live", async () => {
    await mode.getByRole("button", { name: t("settings.mode.enable") }).click();
    const dialog = page.getByRole("alertdialog", { name: t("settings.mode.liveConfirmTitle") });
    await dialog.getByRole("button", { name: t("settings.mode.goLive") }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText(t("settings.mode.liveOn"))).toBeVisible();
    await expect(mode).toContainText(t("mode.live"));
    await expect(mode).toContainText(t("settings.mode.descLive"));
    const menu = await openAccountMenu(page);
    await expect(menu.getByRole("menuitem", { name: t("mode.live") })).toBeVisible();
    await page.keyboard.press("Escape");
  });

  await test.step("back to paper asks first", async () => {
    await mode.getByRole("button", { name: t("settings.mode.backToPaper") }).click();
    const dialog = page.getByRole("alertdialog", { name: t("settings.mode.confirmTitle") });
    await dialog.getByRole("button", { name: t("settings.mode.confirmLabel") }).click();
    await expect(dialog).toBeHidden();
    await expect(mode).toContainText(t("mode.paper"));
    await expect(mode.getByRole("button", { name: t("settings.mode.enable") })).toBeVisible();
  });
});

test("trading mode: ?mock=live shows the live state", async ({ page }) => {
  await page.goto("/settings/trading?mock=live");
  const mode = page.getByRole("region", { name: t("settings.mode.title") });
  await expect(mode).toContainText(t("mode.live"));
  await expect(mode.getByRole("button", { name: t("settings.mode.backToPaper") })).toBeVisible();
  const menu = await openAccountMenu(page);
  await expect(menu.getByRole("menuitem", { name: t("mode.live") })).toBeVisible();
});
