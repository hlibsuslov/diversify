import { allocation, basketRow, pickToken, setWeight, weightFix, weightOf } from "../support/basket.ts";
import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

// Issue #27: an edit changes only its own row; the total comes back to 100% only through the buttons, and the basket is
// saved only at exactly 100% with a share on every row.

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

  await test.step("a token added at 100% starts empty, and the editor asks for its share", async () => {
    await dialog.getByRole("button", { name: t("baskets.dialog.addToken") }).click();
    await expect(weightOf(dialog, 3)).toHaveValue("");
    await expect(weightOf(dialog, 1)).toHaveValue("50");
    await expect(weightOf(dialog, 2)).toHaveValue("50");
    await expect(allocation(dialog)).toContainText(t("baskets.dialog.allocatedAll", { allocated: "100%" }));
    await expect(allocation(dialog)).toContainText(t("baskets.dialog.emptyShare"));
    await expect(create).toBeDisabled();
    await expect(dialog.getByText(t("baskets.dialog.saveNeedsShares"))).toBeVisible();
    await dialog.getByRole("button", { name: t("baskets.dialog.addToken") }).click();
    await expect(weightOf(dialog, 4)).toHaveValue("");
    await pickToken(page, basketRow(dialog, 3), "AAVE");
    await pickToken(page, basketRow(dialog, 4), "PEPE");
  });

  await test.step("each weight stays where it was typed; the line under them follows the total", async () => {
    await setWeight(dialog, 1, "40");
    await expect(allocation(dialog)).toContainText(t("baskets.dialog.allocated", { allocated: "90%", left: "10%" }));
    await setWeight(dialog, 2, "30");
    await expect(allocation(dialog)).toContainText(t("baskets.dialog.allocated", { allocated: "70%", left: "30%" }));
    await setWeight(dialog, 3, "20");
    await setWeight(dialog, 4, "10");
    // Setting the first row again moves nothing else.
    await setWeight(dialog, 1, "40");
    for (const [n, value] of [
      [1, "40"],
      [2, "30"],
      [3, "20"],
      [4, "10"],
    ] as const)
      await expect(weightOf(dialog, n)).toHaveValue(value);
    await expect(allocation(dialog)).toHaveText(t("baskets.dialog.allocatedAll", { allocated: "100%" }));
    await expect(dialog.getByRole("group", { name: t("baskets.dialog.fixes") })).toHaveCount(0);
  });

  await test.step("the basket is saved with those weights", async () => {
    await create.click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText(t("baskets.dialog.created"))).toBeVisible();
    await expect(page.getByRole("img", { name: t("baskets.bar.weights", { list: "40.0%, 30.0%, 20.0%, 10.0%" }) })).toBeVisible();
  });
});

test("what is left or over: the buttons bring the weights to 100%, and Save waits for them", async ({ page }) => {
  // Seeded: TSLA 30%, AAPL 20%, LINK 50%.
  await page.goto("/strategies/baskets");
  await page.getByRole("button", { name: t("baskets.card.edit", { name: "Stocks and blue chips" }) }).click();
  const dialog = page.getByRole("dialog", { name: t("baskets.dialog.editTitle") });
  const save = dialog.getByRole("button", { name: t("baskets.dialog.save") });
  const stable = dialog.getByLabel(t("baskets.dialog.stablePercent"), { exact: true });

  await test.step("a removed token's share becomes what is left, and nothing else moves", async () => {
    await dialog.getByRole("button", { name: t("baskets.dialog.removeRow", { n: 2 }) }).click();
    await expect(weightOf(dialog, 1)).toHaveValue("30");
    await expect(weightOf(dialog, 2)).toHaveValue("50");
    await expect(allocation(dialog)).toHaveText(t("baskets.dialog.allocated", { allocated: "80%", left: "20%" }));
    await expect(save).toBeDisabled();
    await expect(dialog.getByText(t("baskets.dialog.saveNeeds100"))).toBeVisible();
  });

  await test.step("Keep the rest in stablecoins adds a stablecoin share with what is left", async () => {
    await weightFix(dialog, "keepRestStable").click();
    await expect(stable).toHaveValue("20");
    await expect(allocation(dialog)).toHaveText(t("baskets.dialog.allocatedAll", { allocated: "100%" }));
    // The button is gone with the gap it closed: focus lands on the line that says so.
    await expect(allocation(dialog)).toBeFocused();
    await expect(save).toBeEnabled();
  });

  await test.step("over 100%: Scale to 100% keeps the proportions; Fill the rest is not offered", async () => {
    await stable.fill("30");
    await stable.press("Enter");
    await expect(allocation(dialog)).toHaveText(t("baskets.dialog.over", { over: "10%" }));
    await expect(save).toBeDisabled();
    await expect(weightFix(dialog, "fillRest")).toHaveCount(0);
    await expect(weightFix(dialog, "keepRestStable")).toHaveCount(0);
    await weightFix(dialog, "scaleTo100").click();
    await expect(weightOf(dialog, 1)).toHaveValue("27.27");
    await expect(weightOf(dialog, 2)).toHaveValue("45.46");
    await expect(stable).toHaveValue("27.27");
    await expect(allocation(dialog)).toHaveText(t("baskets.dialog.allocatedAll", { allocated: "100%" }));
  });

  await test.step("under 100%: Fill the rest gives what is left to the token rows not set by hand", async () => {
    await setWeight(dialog, 1, "20");
    await expect(allocation(dialog)).toHaveText(t("baskets.dialog.allocated", { allocated: "92.73%", left: "7.27%" }));
    await weightFix(dialog, "fillRest").click();
    // LINK was never set by hand; TSLA and the stablecoin share stay as they are.
    await expect(weightOf(dialog, 2)).toHaveValue("52.73");
    await expect(weightOf(dialog, 1)).toHaveValue("20");
    await expect(stable).toHaveValue("27.27");
    await save.click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText(t("baskets.dialog.updated"))).toBeVisible();
  });
});
