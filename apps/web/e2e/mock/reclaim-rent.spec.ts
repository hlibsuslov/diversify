import { expectCurrentPage } from "../support/app.ts";
import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

test("automatic reclaim of Solana account deposits: off by default, on only after a confirmation, off at once", async ({ page }) => {
  await page.goto("/settings");
  await expectCurrentPage(page, "settings");
  const card = page.getByRole("region", { name: t("settings.rent.title") });
  const toggle = card.getByRole("switch", { name: t("settings.rent.label") });
  await expect(toggle).not.toBeChecked();
  await expect(card).toContainText(t("settings.rent.help"));

  await test.step("cancelling the confirmation leaves it off", async () => {
    await toggle.click();
    const dialog = page.getByRole("alertdialog", { name: t("settings.rent.confirmTitle") });
    await dialog.getByRole("button", { name: t("common.cancel") }).click();
    await expect(dialog).toBeHidden();
    await expect(toggle).not.toBeChecked();
  });

  await test.step("confirming turns it on", async () => {
    await toggle.click();
    const dialog = page.getByRole("alertdialog", { name: t("settings.rent.confirmTitle") });
    await expect(dialog).toContainText(t("settings.rent.confirmDesc"));
    await dialog.getByRole("button", { name: t("settings.rent.confirmLabel") }).click();
    await expect(dialog).toBeHidden();
    await expect(toggle).toBeChecked();
  });

  await test.step("turning it off needs no confirmation", async () => {
    await toggle.click();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await expect(toggle).not.toBeChecked();
  });
});
