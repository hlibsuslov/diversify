import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

// Duplicate of a basket and of a strategy: a new one filled with the original's settings, saved only when the person says so,
// and never in the place of an unfinished new form.

const STRATEGY = "Forward blue chips to cold storage";
const BASKET = "Stocks and blue chips";

test("a duplicated basket opens as a new one and is saved only on Create", async ({ page }) => {
  await page.goto("/strategies/baskets");
  const more = page.getByRole("button", { name: t("baskets.card.more", { name: BASKET }) });
  await more.press("Enter");
  await page.getByRole("menuitem", { name: t("common.duplicate") }).press("Enter");
  const dialog = page.getByRole("dialog", { name: t("baskets.dialog.newTitle") });
  await expect(dialog.getByLabel(t("baskets.dialog.name"))).toHaveValue(`${BASKET} copy`);
  await dialog
    .getByRole("button", { name: t("common.close"), exact: true })
    .last()
    .click();
  await expect(more).toBeFocused();
  await expect(page.getByRole("button", { name: t("baskets.card.edit", { name: `${BASKET} copy` }) })).toHaveCount(0);

  await more.click();
  await page.getByRole("menuitem", { name: t("common.duplicate") }).click();
  await dialog.getByRole("button", { name: t("baskets.dialog.create") }).click();
  await expect(page.getByRole("button", { name: t("baskets.card.edit", { name: `${BASKET} copy` }) })).toBeVisible();
});

test("a duplicated strategy opens at Review, keeps an unfinished new one, and starts switched off", async ({ page }) => {
  await page.goto("/strategies");
  const newButton = page.getByRole("button", { name: t("home.brief.newStrategy") });
  await newButton.click();
  let dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox").first().fill("Half done");
  await dialog
    .getByRole("button", { name: t("common.close"), exact: true })
    .last()
    .click();

  await page.getByRole("button", { name: t("strategies.card.more", { name: STRATEGY }) }).click();
  await page.getByRole("menuitem", { name: new RegExp(`^${t("common.duplicate")}`) }).click();
  dialog = page.getByRole("dialog", { name: t("strategies.dialog.copyTitle") });
  await expect(dialog.getByText(t("strategies.dialog.copySubtitle"))).toBeVisible();
  await dialog.getByRole("button", { name: t("strategies.dialog.create") }).click();
  await expect(page.getByRole("dialog", { name: `${STRATEGY} copy` })).toBeVisible();
  await expect(page.getByRole("dialog").getByRole("switch", { name: t("home.brief.start", { name: `${STRATEGY} copy` }) })).not.toBeChecked();
  await page.keyboard.press("Escape");

  await newButton.click();
  await expect(page.getByRole("dialog").getByRole("textbox").first()).toHaveValue("Half done");
});
