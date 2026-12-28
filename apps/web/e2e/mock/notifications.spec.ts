import type { Page } from "@playwright/test";
import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

/**
 * Settings › Notifications on the dev mock: a channel that is not set up, waiting for its bind, delivering, and refused by
 * Telegram. Nothing is sent anywhere: the mock answers every Telegram call.
 */

const telegram = (page: Page) => page.getByRole("region", { name: new RegExp(`^${t("settings.telegram.title")}`) });
const reports = (page: Page) => page.getByRole("region", { name: new RegExp(`^${t("settings.telegram.sendWhen")}`) });
const badge = (page: Page, key: Parameters<typeof t>[0]) => telegram(page).getByRole("heading", { level: 2 }).getByText(t(key));
/** Every bind link is confirmed with the master password. */
const confirmPassword = async (page: Page, action: Parameters<typeof t>[0], password = "correct horse") => {
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel(t("auth.vault.masterPassword")).fill(password);
  await dialog.getByRole("button", { name: t(action) }).click();
};
const TOKEN = `123456789:${"A".repeat(35)}`;

test("notifications: not set up, connect a bot, wait for the bind, then it delivers", async ({ page, consoleGuard }) => {
  consoleGuard.allow(/401/);
  await page.goto("/settings/notifications");
  await expect(badge(page, "settings.telegram.statusOff")).toBeVisible();
  // Nothing to report on while there is no channel.
  await expect(reports(page)).toHaveCount(0);

  const token = page.getByLabel(t("settings.telegram.botToken"));
  await token.fill(TOKEN);
  await page.getByLabel(t("settings.telegram.accountField"), { exact: true }).fill("@satoshi_owner");
  await page.getByRole("button", { name: t("settings.telegram.connect") }).click();
  // A wrong password is said in the dialog and costs nothing that was typed.
  await confirmPassword(page, "settings.telegram.connect", "wrong");
  await expect(page.getByRole("dialog")).toContainText(t("auth.vault.wrongPassword"));
  await expect(token).toHaveValue(TOKEN);
  await confirmPassword(page, "settings.telegram.connect");

  await expect(badge(page, "settings.telegram.statusWaiting")).toBeVisible();
  await expect(token).toHaveCount(0);
  await expect(telegram(page).getByRole("link", { name: t("settings.telegram.bindNow") })).toBeVisible();
  // Choices are kept and shown, but the page says they are not delivered yet.
  await expect(reports(page)).toContainText(t("settings.reports.notBound"));

  // The mock "opens" the bind link after a few seconds; the page follows by itself.
  await expect(badge(page, "settings.telegram.statusActive")).toBeVisible({ timeout: 20_000 });
  await expect(
    telegram(page)
      .getByRole("status")
      .filter({ hasText: t("settings.telegram.connected") }),
  ).toBeVisible();
  await expect(telegram(page).locator("[data-mascot]")).toHaveAttribute("data-mascot", "hello");
  await expect(telegram(page)).toContainText("@satoshi_owner");
  await expect(telegram(page)).toContainText(t("settings.telegram.accountId", { id: "100200300" }));
  await expect(reports(page)).not.toContainText(t("settings.reports.notBound"));
});

test("notifications: waiting for the bind — a fresh link, then cancelling the setup asks first", async ({ page }) => {
  await page.goto("/settings/notifications?mock=tg-waiting");
  await expect(badge(page, "settings.telegram.statusWaiting")).toBeVisible();
  await page.getByRole("button", { name: t("settings.telegram.bindGetLink") }).click();
  await confirmPassword(page, "settings.telegram.bindGetLink");
  await expect(telegram(page).getByRole("link", { name: t("settings.telegram.bindNow") })).toHaveAttribute("href", /^https:\/\/t\.me\//);

  await page.getByRole("button", { name: t("settings.telegram.cancelSetup") }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText(t("settings.telegram.cancelSetupDesc"));
  await dialog.getByRole("button", { name: t("settings.telegram.keepSetup") }).click();
  await expect(badge(page, "settings.telegram.statusWaiting")).toBeVisible();

  await page.getByRole("button", { name: t("settings.telegram.cancelSetup") }).click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: t("settings.telegram.cancelSetup") })
    .click();
  await expect(badge(page, "settings.telegram.statusOff")).toBeVisible();
});

test("notifications: delivering — reports counted the same on both pages, moving them to another account", async ({ page }) => {
  await page.goto("/settings/notifications?mock=tg-active");
  await expect(badge(page, "settings.telegram.statusActive")).toBeVisible();
  await expect(reports(page)).toContainText(t("settings.integrations.reportsOn", { on: 5, total: 6 }));

  await test.step("a report switch applies at once and the count follows", async () => {
    const confirmations = page.getByRole("switch", { name: t("settings.telegram.evConfirmations") });
    await expect(confirmations).not.toBeChecked();
    await confirmations.click();
    await expect(confirmations).toBeChecked();
    await expect(reports(page)).toContainText(t("settings.integrations.reportsOn", { on: 6, total: 6 }));
  });

  await test.step("another account is one step: its name, the password, its link; the reports stay where they are meanwhile", async () => {
    const change = telegram(page).getByRole("button", { name: t("settings.telegram.changeAccount") });
    await expect(telegram(page)).toContainText("@satoshi_owner");
    await change.click();
    const field = page.getByLabel(t("settings.telegram.accountField"), { exact: true });
    await expect(field).toBeFocused();
    // Closing the form gives the focus back to the row it was opened from.
    await telegram(page)
      .getByRole("button", { name: t("common.cancel") })
      .click();
    await expect(change).toBeFocused();

    await change.click();
    await field.fill("@new_owner");
    await telegram(page)
      .getByRole("button", { name: t("settings.telegram.bindGetLink") })
      .click();
    await expect(page.getByRole("dialog")).toContainText(t("settings.telegram.linkTitle", { owner: "@new_owner" }));
    await confirmPassword(page, "settings.telegram.bindGetLink");
    await expect(telegram(page)).toContainText(t("settings.telegram.waitingTitle", { owner: "@new_owner" }));
    await expect(telegram(page)).toContainText(t("settings.telegram.movingDesc", { recipient: "@satoshi_owner" }));
    await expect(telegram(page).getByRole("link", { name: t("settings.telegram.bindNow") })).toBeVisible();
    // The mock "opens" the link; the new account takes over and the step goes away.
    await expect(telegram(page).getByRole("definition").filter({ hasText: "@new_owner" })).toBeVisible({ timeout: 20_000 });
    await expect(telegram(page).getByRole("link", { name: t("settings.telegram.bindNow") })).toHaveCount(0);
  });

  await test.step("the summary time is saved with the bar, or dropped", async () => {
    const time = page.getByLabel(t("settings.telegram.summaryTime"));
    await time.fill("09:30");
    const bar = page.getByRole("region", { name: t("settings.form.unsaved") });
    await expect(bar).toContainText(t("settings.reports.summaryTimeHelp", { time: "09:30" }));
    await bar.getByRole("button", { name: t("settings.form.discard") }).click();
    await expect(time).toHaveValue("08:00");
    await time.fill("09:30");
    await page
      .getByRole("region", { name: t("settings.form.unsaved") })
      .getByRole("button", { name: t("settings.form.save") })
      .click();
    await expect(page.getByRole("region", { name: t("settings.form.unsaved") })).toHaveCount(0);
    await expect(time).toHaveValue("09:30");
  });

  await test.step("a double click sends one test message", async () => {
    await page.getByRole("button", { name: t("settings.telegram.sendTest") }).dblclick();
    await expect(page.getByText(t("settings.telegram.testSent"))).toHaveCount(1);
  });

  await test.step("the Overview shows the same count", async () => {
    await page
      .getByRole("navigation", { name: t("settings.nav.label") })
      .getByRole("link", { name: t("settings.shell.pages.overview") })
      .click();
    const line = page.locator("[data-settings-content]").getByRole("link", { name: new RegExp(`^${t("settings.integrations.factReports")}`) });
    await expect(line).toContainText(t("settings.shell.overview.someOn", { on: 6, total: 6 }));
  });
});

test("notifications: a report switch says what happened to it in its own row, and a failed save can be tried again", async ({ page, consoleGuard }) => {
  consoleGuard.allow(/503/);
  await page.goto("/settings/notifications?mock=tg-active,tg-save-fails");
  const confirmations = page.getByRole("switch", { name: t("settings.telegram.evConfirmations") });
  const row = reports(page).getByRole("listitem").filter({ has: confirmations });
  await confirmations.click();
  // The switch stays where the server has it; the row says so and the error toast is still shown.
  await expect(row).toContainText(t("settings.shell.row.failed"));
  await expect(confirmations).not.toBeChecked();
  await expect(page.getByText("Couldn't save the report setting")).toBeVisible();
  await row.getByRole("button", { name: t("settings.shell.row.retry") }).click();
  await expect(row).toContainText(t("settings.shell.row.saved"));
  await expect(confirmations).toBeChecked();
  // "Saved" is said for a moment, not kept as a state.
  await expect(row).not.toContainText(t("settings.shell.row.saved"));
});

test("notifications: changing the bot can be cancelled; the token does not stay in the form", async ({ page }) => {
  await page.goto("/settings/notifications?mock=tg-active");
  await page.getByRole("button", { name: t("settings.telegram.changeBot") }).click();
  await expect(telegram(page)).toContainText(t("settings.telegram.replaceNote"));
  await page.getByLabel(t("settings.telegram.botToken")).fill(TOKEN);
  await page.getByRole("button", { name: t("settings.telegram.keepCurrent") }).click();
  await expect(badge(page, "settings.telegram.statusActive")).toBeVisible();
  await page.getByRole("button", { name: t("settings.telegram.changeBot") }).click();
  await expect(page.getByLabel(t("settings.telegram.botToken"))).toHaveValue("");
});

test("notifications: disconnecting asks first, without repeating names", async ({ page }) => {
  await page.goto("/settings/notifications?mock=tg-active");
  await page.getByRole("button", { name: t("settings.telegram.disconnectBot") }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText(t("settings.telegram.disconnectTitle"));
  await expect(dialog).not.toContainText("@");
  await dialog.getByRole("button", { name: t("settings.telegram.disconnectBot") }).click();
  await expect(badge(page, "settings.telegram.statusOff")).toBeVisible();
  await expect(reports(page)).toHaveCount(0);
});

test("notifications: Telegram refuses the bot — the state says so and a failed test gives the next step", async ({ page, consoleGuard }) => {
  consoleGuard.allow(/502/);
  await page.goto("/settings/notifications?mock=tg-error");
  await expect(badge(page, "settings.telegram.statusError")).toBeVisible();
  await expect(telegram(page)).toContainText(t("settings.telegram.problemTitle"));
  await expect(reports(page)).toContainText(t("settings.reports.failing"));
  await page.getByRole("button", { name: t("settings.telegram.sendTest") }).click();
  await expect(page.getByText(t("settings.telegram.testFailed"))).toBeVisible();
  await expect(page.getByText(t("settings.telegram.testSent"))).toHaveCount(0);
});

test("notifications: the bot picture is chosen in a dialog", async ({ page }) => {
  await page.goto("/settings/notifications?mock=tg-active");
  await page.getByRole("button", { name: "Change the bot picture" }).click();
  const dialog = page.getByRole("dialog", { name: "Bot picture" });
  await dialog.getByRole("button", { name: "Asleep" }).click();
  await dialog.getByRole("button", { name: "Show on a white ground" }).click();
  await dialog.getByRole("button", { name: "Set picture" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('#telegram img[src="/telegram-avatars/sleep-light.webp"]')).toBeVisible();
});

test("notifications: the bot's name and texts are edited in a dialog", async ({ page }) => {
  await page.goto("/settings/notifications?mock=tg-active");
  await page.getByRole("button", { name: "Edit the bot's profile" }).click();
  const dialog = page.getByRole("dialog", { name: "Edit the bot's profile" });
  await dialog.getByLabel("Name").fill("My basket");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator("#telegram")).toContainText("My basket");
});
