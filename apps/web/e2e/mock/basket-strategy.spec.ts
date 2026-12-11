import { allocation, basketRow, pickToken, setWeight, weightFix, weightOf } from "../support/basket.ts";
import { expect, test } from "../support/fixtures.ts";
import { t, tPattern } from "../support/i18n.ts";

test("basket and strategy: a basket saves at 100%, the strategy pays with stablecoins and is saved paused", async ({ page }) => {
  await page.goto("/strategies/baskets");

  await test.step("basket: every row needs a token, and Create waits until the weights add up to 100%", async () => {
    await page
      .getByRole("button", { name: t("baskets.page.newBasket") })
      .first()
      .click();
    const dialog = page.getByRole("dialog", { name: t("baskets.dialog.newTitle") });
    const create = dialog.getByRole("button", { name: t("baskets.dialog.create") });
    await create.click();
    await expect(dialog.getByRole("alert")).toHaveText(t("baskets.dialog.chooseEveryRow"));

    await dialog.getByRole("textbox", { name: t("baskets.dialog.name") }).fill("E2E blue chips");
    await pickToken(page, basketRow(dialog, 1), "LINK");
    await pickToken(page, basketRow(dialog, 2), "UNI");
    await expect(weightOf(dialog, 1)).toHaveValue("50");
    await expect(weightOf(dialog, 2)).toHaveValue("50");

    // An edit changes its own row only: the editor says how far off the total is, and Create waits.
    await setWeight(dialog, 1, "70");
    await expect(weightOf(dialog, 2)).toHaveValue("50");
    await expect(allocation(dialog)).toHaveText(t("baskets.dialog.over", { over: "20%" }));
    await expect(create).toBeDisabled();
    await expect(dialog.getByText(t("baskets.dialog.saveNeeds100"))).toBeVisible();
    await setWeight(dialog, 2, "20");
    await expect(weightOf(dialog, 1)).toHaveValue("70");
    await expect(allocation(dialog)).toHaveText(t("baskets.dialog.allocated", { allocated: "90%", left: "10%" }));
    // Both rows were set by hand, so the rest goes to the one set last.
    await weightFix(dialog, "fillRest").click();
    await expect(weightOf(dialog, 2)).toHaveValue("30");
    await expect(weightOf(dialog, 1)).toHaveValue("70");
    await expect(allocation(dialog)).toHaveText(t("baskets.dialog.allocatedAll", { allocated: "100%" }));
    await expect(create).toBeEnabled();

    await create.click();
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

    // A new strategy starts paused: the switch is off and is left off.
    const start = dialog.getByRole("switch", { name: t("strategies.fields.startCollecting") });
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
  // The panel says new strategies start paused ("New ones start paused." on the empty Strategies page) and the API's
  // StrategyInput defaults `enabled` to false: the form's "Start collecting deposits" switch must start off too.
  await page.goto("/strategies");
  await page
    .getByRole("button", { name: t("home.brief.newStrategy") })
    .first()
    .click();
  const start = page.getByRole("dialog", { name: t("strategies.dialog.newTitle") }).getByRole("switch", { name: t("strategies.fields.startCollecting") });
  await expect(start).toBeVisible();
  expect(await start.isChecked()).toBe(false);
});

test("a new strategy does not catch up unless asked: the Each batch setting starts at Off", async ({ page }) => {
  await page.goto("/strategies");
  await page
    .getByRole("button", { name: t("home.brief.newStrategy") })
    .first()
    .click();
  const dialog = page.getByRole("dialog", { name: t("strategies.dialog.newTitle") });
  await dialog.getByRole("button", { name: new RegExp(`^${t("strategies.advanced.title")}`) }).click();
  await dialog.getByRole("button", { name: new RegExp(`^${t("strategies.advanced.batch")}`) }).click();
  const speed = dialog.getByRole("radiogroup", { name: t("strategies.batch.catchUp") });
  await expect(speed.getByRole("radio", { name: t("strategies.batch.preset.off") })).toBeChecked();
  await expect(dialog.getByText(t("strategies.batch.copy.off"))).toBeVisible();
  await speed.getByRole("radio", { name: t("strategies.batch.preset.gently") }).click();
  await expect(dialog.getByText(t("strategies.batch.copy.gently"))).toBeVisible();
});

test("the fee limit shows the smallest buy it allows, and a new strategy buys as many tokens as that allows", async ({ page }) => {
  await page.goto("/strategies");
  await page
    .getByRole("button", { name: t("home.brief.newStrategy") })
    .first()
    .click();
  const dialog = page.getByRole("dialog", { name: t("strategies.dialog.newTitle") });
  await dialog.getByRole("button", { name: new RegExp(`^${t("strategies.advanced.title")}`) }).click();
  await expect(dialog.getByText(t("strategies.brief.upToAuto", { mode: t("strategies.brief.catchUp", { speed: "off" }) }))).toBeVisible();
  await dialog.getByRole("button", { name: new RegExp(`^${t("strategies.advanced.batch")}`) }).click();
  const most = dialog.getByRole("textbox", { name: t("strategies.batch.mostTokens") });
  await expect(most).toHaveValue("");
  await expect(most).toHaveAttribute("placeholder", t("strategies.batch.mostTokensAuto"));

  // Ethereum in the dev data: a $0.31 swap and its approval, paid with USDC or USDT. At 2% the smallest buy is $20.67.
  await dialog.getByRole("button", { name: new RegExp(`^${t("strategies.advanced.costs")}`) }).click();
  const limit = dialog.getByRole("textbox", { name: new RegExp(`^${t("strategies.costs.maxFee")}`) });
  await limit.fill("2");
  await expect(dialog.getByText(t("strategies.costs.smallestBuy", { amount: "$20.67", fee: "$0.41" }))).toBeVisible();
  await limit.fill("4");
  await expect(dialog.getByText(t("strategies.costs.smallestBuy", { amount: "$10.33", fee: "$0.41" }))).toBeVisible();
});

test("basket change: the editor says what the next buys favour before saving, the strategy shows holdings against targets", async ({ page }) => {
  // A seeded strategy that catches up gently and holds NVDA, which has left its basket.
  const strategy = "Daily stocks and blue chips";

  await test.step("the basket editor names each strategy that buys the basket and where its next buys go", async () => {
    await page.goto("/strategies/baskets");
    await page.getByRole("button", { name: t("baskets.card.edit", { name: "Stocks and blue chips" }) }).click();
    const dialog = page.getByRole("dialog", { name: t("baskets.dialog.editTitle") });
    const effect = dialog.getByRole("region", { name: t("baskets.dialog.effectTitle") });
    const favour = tPattern("baskets.dialog.effectFavour");
    await expect(effect).toContainText(strategy);
    await expect(effect).toContainText(favour);
    // Only a basket that adds up to 100% is worked out; a weight changed in the form is, once it does, without saving.
    await setWeight(dialog, 1, "10");
    await expect(effect).toBeHidden();
    await weightFix(dialog, "fillRest").click();
    await expect(weightOf(dialog, 2)).toHaveValue("30");
    await expect(weightOf(dialog, 3)).toHaveValue("60");
    await expect(effect).toContainText(strategy);
    await expect(effect).toContainText(favour);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  });

  await test.step("the strategy shows each token's target, current share, next buy and what is going on", async () => {
    await page
      .getByRole("navigation", { name: t("strategies.nav.label") })
      .getByRole("link", { name: t("strategies.nav.strategies") })
      .click();
    await page.getByRole("button", { name: strategy, exact: true }).click();
    const dialog = page.getByRole("dialog", { name: strategy });
    await expect(dialog.getByText(tPattern("strategies.holdings.nextLine"))).toBeVisible();

    await dialog.getByRole("tab", { name: t("strategies.dialog.tabPerformance") }).click();
    const table = dialog.getByRole("table");
    // From the start: the Now header also holds the button that explains Target and Now.
    for (const column of ["token", "target", "now", "nextBuy", "note"] as const)
      await expect(table.getByRole("columnheader", { name: new RegExp(`^${t(`strategies.holdings.${column}`)}`) })).toBeVisible();
    // NVDA left the basket: it is kept, counted, and never bought again.
    const nvda = table.getByRole("row", { name: /NVDA/ });
    await expect(nvda).toContainText(t("strategies.holdings.status.removed"));
    await expect(nvda.getByRole("cell").nth(3)).toHaveText("—");
    await dialog.getByRole("button", { name: t("strategies.holdings.explainLabel") }).focus();
    await expect(page.getByRole("tooltip")).toContainText(t("strategies.holdings.explain"));
  });
});
