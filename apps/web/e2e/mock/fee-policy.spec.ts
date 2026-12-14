import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

test("fee policy: each buy by default; the whole batch adds the per-buy cap, which a hybrid budget requires", async ({ page }) => {
  await page.goto("/strategies");
  await page
    .getByRole("button", { name: t("home.brief.newStrategy") })
    .first()
    .click();
  const dialog = page.getByRole("dialog", { name: t("strategies.dialog.newTitle") });
  await dialog.getByRole("button", { name: new RegExp(`^${t("strategies.advanced.title")}`) }).click();
  await dialog.getByRole("button", { name: new RegExp(`^${t("strategies.advanced.costs")}`) }).click();

  await dialog.getByRole("textbox", { name: new RegExp(`^${t("strategies.costs.maxFee")}`) }).fill("2");
  const policy = dialog.getByRole("combobox", { name: t("strategies.costs.feePolicy") });
  await expect(policy).toContainText(t("strategies.costs.feePolicyOption.individual"));
  const cap = dialog.getByRole("textbox", { name: new RegExp(`^${t("strategies.costs.maxLegFee")}`) });
  await expect(cap).toHaveCount(0);

  await policy.click();
  await page.getByRole("option", { name: t("strategies.costs.feePolicyOption.portfolio") }).click();
  await expect(dialog.getByText(t("strategies.costs.feePolicyHelp.portfolio"))).toBeVisible();
  // Blank means three times the limit.
  await expect(cap).toHaveAttribute("placeholder", "6");

  await policy.click();
  await page.getByRole("option", { name: t("strategies.costs.feePolicyOption.hybrid") }).click();
  await expect(cap).toBeVisible();
});
