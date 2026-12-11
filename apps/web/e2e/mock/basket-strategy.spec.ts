import { basketRow, pickToken, setWeight, weightOf } from "../support/basket.ts";
import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

test("basket and strategy: weights stay at 100%, the strategy pays with stablecoins and is saved paused", async ({ page }) => {
  await page.goto("/strategies/baskets");

  await test.step("basket: every row needs a token, weights always add up to 100%", async () => {
    await page
      .getByRole("button", { name: t("baskets.page.newBasket") })
      .first()
      .click();
    const dialog = page.getByRole("dialog", { name: t("baskets.dialog.newTitle") });
    await dialog.getByRole("button", { name: t("baskets.dialog.create") }).click();
    await expect(dialog.getByRole("alert")).toHaveText(t("baskets.dialog.chooseEveryRow"));

    await dialog.getByRole("textbox", { name: t("baskets.dialog.name") }).fill("E2E blue chips");
    await pickToken(page, basketRow(dialog, 1), "LINK");
    await pickToken(page, basketRow(dialog, 2), "UNI");
    await expect(weightOf(dialog, 1)).toHaveValue("50");
    await expect(weightOf(dialog, 2)).toHaveValue("50");

    // A weight is never taken alone: the other rows make up the rest, so the total cannot leave 100%.
    await setWeight(dialog, 1, "70");
    await expect(weightOf(dialog, 2)).toHaveValue("30");
    await setWeight(dialog, 2, "150");
    await expect(weightOf(dialog, 2)).toHaveValue("99.99");
    await expect(weightOf(dialog, 1)).toHaveValue("0.01");
    await dialog.getByRole("button", { name: t("baskets.dialog.splitEqually") }).click();
    await expect(weightOf(dialog, 1)).toHaveValue("50");
    await setWeight(dialog, 1, "70");
    await expect(weightOf(dialog, 2)).toHaveValue("30");

    await dialog.getByRole("button", { name: t("baskets.dialog.create") }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText(t("baskets.dialog.created"))).toBeVisible();
    await expect(page.getByRole("button", { name: t("baskets.card.edit", { name: "E2E blue chips" }) })).toBeVisible();
  });

  await test.step("strategy: pays with USDC and USDT unless changed", async () => {
    // In-app navigation: a reload would start the dev mock over, without the basket.
    await page
      .getByRole("navigation", { name: t("strategies.nav.label") })
      .getByRole("link", { name: t("strategies.nav.strategies") })
      .click();
    await page
      .getByRole("button", { name: t("home.brief.newStrategy") })
      .first()
      .click();
    const dialog = page.getByRole("dialog", { name: t("strategies.dialog.newTitle") });
    await dialog.getByRole("textbox", { name: t("strategies.advanced.name") }).fill("E2E strategy");

    await expect(
      dialog.getByRole("radiogroup", { name: t("strategies.trigger.label") }).getByRole("radio", { name: t("strategies.trigger.chosen") }),
    ).toBeChecked();
    const stables = dialog.getByRole("toolbar", { name: t("strategies.trigger.stablecoins") });
    await expect(stables.getByRole("button", { name: "USDC" })).toHaveAttribute("aria-pressed", "true");
    await expect(stables.getByRole("button", { name: "USDT" })).toHaveAttribute("aria-pressed", "true");
    await expect(dialog.getByRole("checkbox", { name: t("strategies.trigger.native", { symbol: "ETH" }) })).not.toBeChecked();

    await dialog.getByRole("combobox", { name: new RegExp(`^${t("strategies.allocation.basket")}`) }).click();
    await page.getByRole("option", { name: "E2E blue chips" }).click();

    const start = dialog.getByRole("switch", { name: t("strategies.fields.startCollecting") });
    await expect(start).toBeChecked();
    await start.click();
    await expect(start).not.toBeChecked();

    await dialog.getByRole("button", { name: t("strategies.dialog.create") }).click();
    await expect(page.getByText(t("strategies.dialog.created"))).toBeVisible();
    // Once saved, the window is titled with the strategy's name, shows it paused and opens on its deposit address.
    const saved = page.getByRole("dialog", { name: "E2E strategy" });
    await expect(saved.getByRole("tab", { name: t("strategies.dialog.tabDeposit") })).toHaveAttribute("aria-selected", "true");
    await expect(saved.getByRole("switch", { name: t("home.brief.start", { name: "E2E strategy" }) })).not.toBeChecked();
    await page.keyboard.press("Escape");
    await expect(saved).toBeHidden();
  });

  await expect(page.getByRole("switch", { name: t("home.brief.start", { name: "E2E strategy" }) })).not.toBeChecked();
});

test("a new strategy starts paused unless switched on", async ({ page }) => {
  // BUG: the panel says new strategies start paused ("New ones start paused." on the empty Strategies page, and the
  // API's StrategyInput defaults `enabled` to false), but the form's "Start collecting deposits" switch starts on, so
  // a strategy saved as it opens is enabled at once. The form or the text is wrong; drop test.fail() once they agree.
  test.fail();
  await page.goto("/strategies");
  await page
    .getByRole("button", { name: t("home.brief.newStrategy") })
    .first()
    .click();
  const start = page.getByRole("dialog", { name: t("strategies.dialog.newTitle") }).getByRole("switch", { name: t("strategies.fields.startCollecting") });
  await expect(start).toBeVisible();
  expect(await start.isChecked()).toBe(false);
});
