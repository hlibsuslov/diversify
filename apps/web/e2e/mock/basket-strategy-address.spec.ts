import type { Page } from "@playwright/test";
import { expect, test } from "../support/fixtures.ts";
import { chooseStrategySection } from "../support/app.ts";
import { pickerOption, tokenPicker } from "../support/basket.ts";
import { t, tPlural } from "../support/i18n.ts";

// A basket is refused because of a strategy that uses it: the refusal names the strategy, leads to the address it lacks, and the
// basket's edit is still there afterwards. The form takes that address before any basket buys on its network.
const STRATEGY = "Forward blue chips to cold storage";
const BASKET = "Blue chips";

async function openBasket(page: Page) {
  await page.goto("/strategies/baskets?edit=b_blue");
  const dialog = page.getByRole("dialog", { name: t("baskets.dialog.editTitle") });
  await expect(dialog.getByLabel(t("baskets.dialog.name"), { exact: true })).toHaveValue(new RegExp(BASKET, "i"));
  return dialog;
}

test("a Solana token in a basket whose strategy has no Solana address: the refusal leads to the address and the edit is kept", async ({
  page,
  consoleGuard,
}) => {
  consoleGuard.allow(/400/);
  const basket = await openBasket(page);
  await basket.getByRole("button", { name: t("baskets.dialog.addToken") }).click();
  const picker = tokenPicker(page);
  await picker.getByRole("radio", { name: "Solana", exact: true }).click();
  await pickerOption(picker, "JUP").click();
  await picker.getByRole("button", { name: tPlural("pickers.dialog.add", 1) }).click();
  await basket.getByRole("button", { name: t("baskets.dialog.save") }).click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: t("strategies.send.own") })
    .click();

  await test.step("the refusal names the strategy and the network", async () => {
    await expect(basket.getByRole("alert")).toContainText(t("api.strategyLacksAddress", { name: t("common.quoted", { text: STRATEGY }), chain: "Solana" }));
  });

  await basket.getByRole("link", { name: t("baskets.dialog.addStrategyAddress") }).click();
  const strategy = page.getByRole("dialog", { name: STRATEGY });
  await test.step("the strategy opens on the Solana address, optional until a basket buys there", async () => {
    const solana = strategy.getByRole("combobox", { name: "Solana", exact: true });
    await expect(solana).toBeFocused();
    await expect(strategy.getByText(t("strategies.destination.later"))).toBeVisible();
    await solana.click();
    await page.getByRole("option", { name: /^Phantom \(Solana\)/ }).click();
    await strategy.getByRole("button", { name: t("strategies.dialog.saveChanges") }).click();
    await expect(page.getByText(t("strategies.dialog.updated"))).toBeVisible();
    await expect(strategy).toBeHidden();
  });

  await test.step("the saved address is still in the form", async () => {
    await page.getByRole("button", { name: STRATEGY, exact: true }).click();
    await strategy.getByRole("tab", { name: t("strategies.dialog.tabSettings") }).click();
    await chooseStrategySection(strategy, "destination");
    await expect(strategy.getByRole("combobox", { name: "Solana", exact: true })).toContainText("Phantom (Solana)");
    await page.keyboard.press("Escape");
    await expect(strategy).toBeHidden();
  });

  await test.step("back in the basket the edit is still there, and now it saves", async () => {
    await page.getByRole("link", { name: t("strategies.nav.baskets") }).click();
    await page.getByRole("button", { name: /^Edit Blue/i }).click();
    await expect(basket.getByText("JUP").first()).toBeVisible();
    await basket.getByRole("button", { name: t("baskets.dialog.save") }).click();
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: t("strategies.send.own") })
      .click();
    await expect(page.getByText(t("baskets.dialog.updated"))).toBeVisible();
    await expect(basket).toBeHidden();
  });
});
