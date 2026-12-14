import { expectCurrentPage } from "../support/app.ts";
import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

test("venues: each is off by default, turned on only after a confirmation, and turned off at once", async ({ page }) => {
  await page.goto("/settings");
  await expectCurrentPage(page, "settings");
  const card = page.getByRole("region", { name: t("settings.venues.title") });
  const jupiter = card.getByRole("switch", { name: t("settings.venues.jupiter") });
  const uniswap = card.getByRole("switch", { name: t("settings.venues.uniswap") });
  await expect(jupiter).not.toBeChecked();
  await expect(uniswap).not.toBeChecked();

  await test.step("cancelling the confirmation leaves it off", async () => {
    await jupiter.click();
    const dialog = page.getByRole("alertdialog", { name: t("settings.venues.confirmTitle") });
    await dialog.getByRole("button", { name: t("common.cancel") }).click();
    await expect(dialog).toBeHidden();
    await expect(jupiter).not.toBeChecked();
  });

  await test.step("confirming turns only that venue on", async () => {
    await jupiter.click();
    const dialog = page.getByRole("alertdialog", { name: t("settings.venues.confirmTitle") });
    await dialog.getByRole("button", { name: t("settings.venues.confirmLabel") }).click();
    await expect(dialog).toBeHidden();
    await expect(jupiter).toBeChecked();
    await expect(uniswap).not.toBeChecked();
  });

  await test.step("turning it off needs no confirmation", async () => {
    await jupiter.click();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await expect(jupiter).not.toBeChecked();
  });
});
