import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

test("trading limits: blank and 0 are told apart, a wrong value gets focus, and leaving with changes asks first", async ({ page }) => {
  await page.goto("/settings/trading");
  const limits = page.getByRole("region", { name: t("settings.form.limitsTitle") });
  const daily = limits.getByLabel(t("settings.form.dailyTotal"));
  const maxSwap = limits.getByLabel(t("settings.form.maxSwap"));
  const bar = page.getByRole("region", { name: t("settings.form.unsaved") });

  await test.step("blank means no limit, 0 stops every buy", async () => {
    await daily.fill("");
    await expect(limits).toContainText(t("settings.form.limitNone"));
    await daily.fill("0");
    await expect(limits).toContainText(t("settings.form.limitZero"));
    await expect(bar).toBeVisible();
  });

  await test.step("an invalid amount is refused before anything is sent, with focus on it", async () => {
    await maxSwap.fill("-5");
    await bar.getByRole("button", { name: t("settings.form.save") }).click();
    await expect(limits.getByText(t("settings.form.blankOrMore"))).toBeVisible();
    await expect(maxSwap).toBeFocused();
  });

  await test.step("leaving the page with unsaved changes asks; staying keeps them", async () => {
    await page
      .getByRole("navigation", { name: t("settings.nav.label") })
      .getByRole("link", { name: t("settings.shell.pages.deposits") })
      .click();
    const dialog = page.getByRole("alertdialog", { name: t("settings.save.leaveTitle") });
    await dialog.getByRole("button", { name: t("settings.save.stay") }).click();
    await expect(page).toHaveURL(/\/settings\/trading$/);
    await expect(maxSwap).toHaveValue("-5");
  });

  await test.step("a valid amount saves and the bar goes away", async () => {
    await maxSwap.fill("250.5");
    await daily.fill("");
    await bar.getByRole("button", { name: t("settings.form.save") }).click();
    await expect(page.getByText(t("settings.form.saved"), { exact: true })).toBeVisible();
    await expect(bar).toBeHidden();
    await expect(maxSwap).toHaveValue("250.5");
    await expect(daily).toHaveValue("");
  });

  await test.step("with nothing unsaved, leaving does not ask", async () => {
    await page
      .getByRole("navigation", { name: t("settings.nav.label") })
      .getByRole("link", { name: t("settings.shell.pages.deposits") })
      .click();
    await expect(page).toHaveURL(/\/settings\/deposits$/);
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
  });
});
