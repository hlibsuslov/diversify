import { expectCurrentPage } from "../support/app.ts";
import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

test("venues: each is off by default, turned on only after a confirmation, and turned off at once", async ({ page }) => {
  await page.goto("/settings/buying");
  await expectCurrentPage(page, "settings");
  const card = page.getByRole("region", { name: t("settings.venues.title") });
  const jupiter = card.getByRole("switch", { name: t("settings.venues.jupiter") });
  const uniswap = card.getByRole("switch", { name: t("settings.venues.uniswap") });
  const kyber = card.getByRole("switch", { name: t("settings.venues.kyber") });
  await expect(jupiter).not.toBeChecked();
  await expect(uniswap).not.toBeChecked();
  await expect(kyber).not.toBeChecked();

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
    await dialog.getByRole("button", { name: t("settings.venues.confirmLabel", { venue: t("settings.venues.jupiter") }) }).click();
    await expect(dialog).toBeHidden();
    await expect(jupiter).toBeChecked();
    await expect(uniswap).not.toBeChecked();
    await expect(kyber).not.toBeChecked();
  });

  await test.step("turning it off needs no confirmation", async () => {
    await jupiter.click();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await expect(jupiter).not.toBeChecked();
  });
});

test("venues: Uniswap without its key says so, and the way to Connections leads back to the venues", async ({ page }) => {
  await page.goto("/settings/buying");
  const card = page.getByRole("region", { name: t("settings.venues.title") });
  await expect(card).toContainText(t("settings.venues.keyMissing"));
  await card.getByRole("link", { name: t("settings.venues.setUpKey") }).click();
  await expect(page).toHaveURL(/\/settings\/connections#provider-uniswap$/);
  await expect(page.locator("#provider-uniswap")).toContainText(t("settings.connections.items.uniswap.label"));
  // Going there turned nothing on.
  await page.getByRole("link", { name: t("settings.connections.backToBuying") }).click();
  await expect(page).toHaveURL(/\/settings\/buying#venues$/);
  await expect(page.getByRole("region", { name: t("settings.venues.title") }).getByRole("switch", { name: t("settings.venues.uniswap") })).not.toBeChecked();
});
