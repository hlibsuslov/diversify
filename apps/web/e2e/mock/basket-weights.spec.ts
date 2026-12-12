import { addTokens, basketRow, pickToken, pinOf, removeRow, setWeight, weightOf } from "../support/basket.ts";
import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

// The weights always add up to 100%. A weight you type is pinned and stays as typed; the rows not pinned make room.

test("a custom split stays as typed: 40 / 30 / 20 / 10", async ({ page }) => {
  await page.goto("/strategies/baskets");
  await page
    .getByRole("button", { name: t("baskets.page.newBasket") })
    .first()
    .click();
  const dialog = page.getByRole("dialog", { name: t("baskets.dialog.newTitle") });
  const create = dialog.getByRole("button", { name: t("baskets.dialog.create") });
  await dialog.getByRole("textbox", { name: t("baskets.dialog.name") }).fill("E2E split");
  await pickToken(page, basketRow(dialog, 1), "LINK");
  await pickToken(page, basketRow(dialog, 2), "UNI");

  await test.step("added tokens get an equal share", async () => {
    await addTokens(page, dialog, ["AAVE", "PEPE"]);
    for (const n of [1, 2, 3, 4]) await expect(weightOf(dialog, n)).toHaveValue("25");
    await expect(basketRow(dialog, 3).getByRole("combobox")).toContainText("AAVE");
    await expect(basketRow(dialog, 4).getByRole("combobox")).toContainText("PEPE");
  });

  await test.step("each typed weight stays; the rows not set yet make room", async () => {
    await setWeight(dialog, 1, "40");
    for (const n of [2, 3, 4]) await expect(weightOf(dialog, n)).toHaveValue("20");
    await setWeight(dialog, 2, "30");
    await expect(weightOf(dialog, 1)).toHaveValue("40");
    await expect(weightOf(dialog, 3)).toHaveValue("15");
    await setWeight(dialog, 3, "20");
    for (const [n, value] of [
      [1, "40"],
      [2, "30"],
      [3, "20"],
      [4, "10"],
    ] as const)
      await expect(weightOf(dialog, n)).toHaveValue(value);
    await expect(pinOf(dialog, "LINK")).toHaveAttribute("aria-pressed", "true");
    await expect(pinOf(dialog, "PEPE")).toHaveAttribute("aria-pressed", "false");
    await expect(create).toBeEnabled();
  });

  await test.step("the basket is saved with those weights", async () => {
    await create.click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText(t("baskets.dialog.created"))).toBeVisible();
    await expect(page.getByRole("img", { name: t("baskets.bar.weights", { list: "40.0%, 30.0%, 20.0%, 10.0%" }) })).toBeVisible();
  });
});

test("pins and removing a row keep the total at 100%", async ({ page }) => {
  // Seeded: TSLA 30%, AAPL 20%, LINK 50%.
  await page.goto("/strategies/baskets");
  await page.getByRole("button", { name: t("baskets.card.edit", { name: "Stocks and blue chips" }) }).click();
  const dialog = page.getByRole("dialog", { name: t("baskets.dialog.editTitle") });
  const save = dialog.getByRole("button", { name: t("baskets.dialog.save") });

  await test.step("a pinned row keeps its share while the others move", async () => {
    await pinOf(dialog, "TSLAx").click();
    await expect(pinOf(dialog, "TSLAx")).toHaveAttribute("aria-pressed", "true");
    await setWeight(dialog, 2, "40");
    await expect(weightOf(dialog, 1)).toHaveValue("30");
    await expect(weightOf(dialog, 3)).toHaveValue("30");
  });

  await test.step("a removed row's share goes to the rows not pinned", async () => {
    await removeRow(dialog, "LINK", t("baskets.dialog.removeRow", { n: 3 }));
    // Both rows left are pinned (AAPLon was set by hand): the one pinned first, TSLAx, takes the share and is freed.
    await expect(weightOf(dialog, 1)).toHaveValue("60");
    await expect(weightOf(dialog, 2)).toHaveValue("40");
    await expect(pinOf(dialog, "TSLAx")).toHaveAttribute("aria-pressed", "false");
    await save.click();
    await expect(dialog).toBeHidden();
  });
});

test("a stablecoin share starts at 10% and the others make room", async ({ page }) => {
  await page.goto("/strategies/baskets");
  await page.getByRole("button", { name: t("baskets.card.edit", { name: "Stocks and blue chips" }) }).click();
  const dialog = page.getByRole("dialog", { name: t("baskets.dialog.editTitle") });
  await dialog.getByRole("button", { name: t("baskets.dialog.addStable") }).click();
  await expect(dialog.getByLabel(t("baskets.dialog.stablePercent"), { exact: true })).toHaveValue("10");
  await expect(weightOf(dialog, 1)).toHaveValue("27");
  await expect(weightOf(dialog, 2)).toHaveValue("18");
  await expect(weightOf(dialog, 3)).toHaveValue("45");
  await dialog.getByRole("button", { name: t("baskets.dialog.save") }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText(t("baskets.dialog.updated"))).toBeVisible();
});
