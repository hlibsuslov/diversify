import { expectCurrentPage } from "../support/app.ts";
import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

test("cross-chain: once off, turned on only after a confirmation, compared without sending anything", async ({ page }) => {
  await page.goto("/settings/cross-chain?mock=lanes-off");
  await expectCurrentPage(page, "settings");
  const card = page.getByRole("region", { name: t("settings.crossChain.title") });
  await expect(card).toContainText(t("settings.crossChain.off"));
  const toggle = card.getByRole("switch", { name: t("settings.crossChain.enable") });
  await expect(toggle).not.toBeChecked();

  await test.step("switching it on asks first, and cancelling leaves it off", async () => {
    await toggle.click();
    const dialog = page.getByRole("alertdialog", { name: t("settings.crossChain.confirmTitle") });
    await dialog.getByRole("button", { name: t("common.cancel") }).click();
    await expect(dialog).toBeHidden();
    await expect(toggle).not.toBeChecked();
  });

  await test.step("the comparison works while it is off, and says its bridge routes are plans only", async () => {
    await card.getByRole("button", { name: t("settings.crossChain.preview.trigger") }).click();
    const dialog = page.getByRole("dialog", { name: t("settings.crossChain.preview.title") });
    await dialog.getByLabel(t("settings.crossChain.preview.share")).fill("NVDA");
    await dialog.getByRole("button", { name: t("settings.crossChain.preview.run") }).click();
    await expect(dialog.getByText(t("settings.crossChain.preview.off"))).toBeVisible();
    await expect(dialog.getByText(t("settings.crossChain.preview.kind.local_buy"), { exact: true }).first()).toBeVisible();
    await expect(dialog.getByText(t("settings.crossChain.preview.planOnly"), { exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
  });

  await test.step("confirming turns it on, and the bounds can be changed", async () => {
    await toggle.click();
    const dialog = page.getByRole("alertdialog", { name: t("settings.crossChain.confirmTitle") });
    await dialog.getByRole("button", { name: t("settings.crossChain.confirmLabel") }).click();
    await expect(dialog).toBeHidden();
    await expect(card).toContainText(t("settings.crossChain.on"));
    await expect(toggle).toBeChecked();
    await card.locator("#cc-gain").fill("2.5");
    await card.getByRole("button", { name: t("settings.form.save") }).click();
    await expect(page.getByText(t("settings.crossChain.saved"))).toBeVisible();
    await expect(card.locator("#cc-gain")).toHaveValue("2.5");
  });

  await test.step("a bound out of range is refused before anything is sent", async () => {
    await card.locator("#cc-fee").fill("9");
    await card.getByRole("button", { name: t("settings.form.save") }).click();
    await expect(card.getByText(t("settings.crossChain.feeRange"))).toBeVisible();
  });
});

test("cross-chain: a basket across chains splits a deposit and prices each move, reading only", async ({ page }) => {
  await page.goto("/settings/cross-chain");
  const card = page.getByRole("region", { name: t("settings.crossChain.title") });
  await card.getByRole("button", { name: t("settings.crossChain.lanes.trigger") }).click();
  const dialog = page.getByRole("dialog", { name: t("settings.crossChain.lanes.title") });

  await test.step("weights that aren't 100% are refused before anything is asked", async () => {
    await dialog.locator("#lane-ethereum").fill("50");
    await dialog.getByRole("button", { name: t("settings.crossChain.lanes.run") }).click();
    await expect(dialog.getByText(t("settings.crossChain.lanes.weightsError"))).toBeVisible();
    await dialog.locator("#lane-ethereum").fill("20");
  });

  await test.step("$100 on Solana: Solana's share stays, the others move on routes the lane funder runs", async () => {
    await dialog.getByRole("button", { name: t("settings.crossChain.lanes.run") }).click();
    const result = dialog.getByTestId("lanes-result");
    await expect(result.getByText(t("settings.crossChain.lanes.stays"), { exact: true })).toBeVisible();
    // Relay, as the lane funder moves money: no route of this plan is priced only.
    await expect(result.getByText(t("settings.crossChain.lanes.planOnly"), { exact: true })).toHaveCount(0);
    await expect(result.getByRole("table")).toBeVisible();
  });

  await test.step("$2: the other shares wait for an amount worth moving", async () => {
    await dialog.locator("#lane-amount").fill("2");
    await dialog.getByRole("button", { name: t("settings.crossChain.lanes.run") }).click();
    await expect(dialog.getByText(/Waits until \$/).first()).toBeVisible();
  });
});
