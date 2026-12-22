import type { Page } from "@playwright/test";
import { chooseStrategySection, createStrategy, goTo } from "../support/app.ts";
import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

// The address of a new strategy is assigned: a free one of the pool ("Spare address" in the dev mock), chosen by hand only on request.
const SPARE = "Spare address";
const NAME = "E2E pool";

async function open(page: Page) {
  await page.goto("/strategies");
  await page
    .getByRole("button", { name: t("home.brief.newStrategy") })
    .first()
    .click();
  const dialog = page.getByRole("dialog", { name: t("strategies.dialog.newTitle") });
  await dialog.getByRole("textbox", { name: t("strategies.advanced.name") }).fill(NAME);
  await chooseStrategySection(dialog, "source");
  return dialog;
}

test("a new strategy asks for no wallet and gets the free one", async ({ page }) => {
  const dialog = await open(page);
  await expect(dialog.getByText(t("strategies.source.assigned"))).toBeVisible();
  await expect(dialog.getByRole("combobox", { name: t("strategies.source.wallet") })).toHaveCount(0);
  await chooseStrategySection(dialog, "allocation");
  await dialog.getByRole("combobox", { name: new RegExp(`^${t("strategies.allocation.basket")}`) }).click();
  await page.getByRole("option", { name: "DeFi core" }).click();
  await chooseStrategySection(dialog, "destination");
  await dialog
    .getByRole("radiogroup", { name: t("strategies.destination.aria") })
    .getByRole("radio", { name: t("strategies.destination.holdShort") })
    .click();
  await createStrategy(dialog);
  await expect(page.getByText(t("strategies.dialog.created"))).toBeVisible();
  await page.keyboard.press("Escape");
  await goTo(page, "wallets");
  const wallets = page.getByRole("region", { name: t("wallets.groups.strategies") });
  await expect(wallets.locator("[data-slot=card]").filter({ has: page.locator("[data-slot=card-title]", { hasText: SPARE }) })).toContainText(NAME);
  await expect(page.getByRole("region", { name: t("wallets.groups.free") })).toHaveCount(0);
});

test("another wallet is a choice behind a link, says who shares it, and can be undone", async ({ page }) => {
  const dialog = await open(page);
  await dialog.getByRole("button", { name: t("strategies.source.chooseAnother") }).click();
  const wallet = dialog.getByRole("combobox", { name: t("strategies.source.wallet") });
  await wallet.click();
  await expect(page.getByRole("option", { name: SPARE })).toContainText(t("strategies.source.free"));
  await page.getByRole("option", { name: /^BSC deposits/ }).click();
  await expect(dialog.getByText(t("strategies.source.sharedNote", { names: "Daily BNB DeFi" }))).toBeVisible();
  await dialog.getByRole("button", { name: t("strategies.source.assign") }).click();
  await expect(dialog.getByText(t("strategies.source.assigned"))).toBeVisible();
  // The network stays what the wallet was on.
  await expect(dialog.getByRole("combobox", { name: t("strategies.source.network") })).toHaveText("BNB Chain");
});
