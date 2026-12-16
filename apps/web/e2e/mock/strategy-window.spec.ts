import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

// The strategy cards show the rules as tiles, and the wide strategy window lists its settings groups with marks for edits and errors.

const NAME = "Solana majors at $20";

test("a card shows the rules as tiles and the pot against its target", async ({ page }) => {
  await page.goto("/strategies");
  const rules = page.getByRole("list", { name: t("strategies.timing.label") }).first();
  await expect(rules).toBeVisible();
  // Solana majors buys when the pot reaches $20 and holds $14.20.
  await expect(page.getByRole("progressbar", { name: t("strategies.status.potProgress", { pot: "$14.20", target: "$20.00" }) })).toBeVisible();
  await expect(page.getByText(t("strategies.glance.toGo", { amount: "$5.80" }))).toBeVisible();
});

test("the settings list marks an edited group, and closing asks before dropping the edit", async ({ page }) => {
  await page.goto("/strategies");
  await page.getByRole("button", { name: NAME, exact: true }).click();
  const dialog = page.getByRole("dialog", { name: NAME });
  await dialog.getByRole("tab", { name: t("strategies.dialog.tabSettings") }).click();
  const sections = dialog.getByRole("navigation", { name: t("strategies.form.sections") });
  const deposits = sections.getByRole("link", { name: t("strategies.source.title"), exact: true });
  await expect(deposits).toBeVisible();

  await dialog.getByRole("textbox", { name: t("strategies.source.share") }).fill("40");
  await expect(sections.getByRole("link", { name: `${t("strategies.source.title")}, ${t("strategies.form.edited")}` })).toBeVisible();

  await page.keyboard.press("Escape");
  const discard = page.getByRole("alertdialog", { name: t("strategies.dialog.discardTitle") });
  await discard.getByRole("button", { name: t("strategies.dialog.keepEditing") }).click();
  await expect(dialog.getByRole("textbox", { name: t("strategies.source.share") })).toHaveValue("40");

  await page.keyboard.press("Escape");
  await discard.getByRole("button", { name: t("strategies.dialog.discardConfirm") }).click();
  await expect(dialog).toBeHidden();
});

test("a new strategy saved without a basket marks What to buy and the list jumps to it", async ({ page }) => {
  await page.goto("/strategies");
  await page
    .getByRole("button", { name: t("home.brief.newStrategy") })
    .first()
    .click();
  const dialog = page.getByRole("dialog", { name: t("strategies.dialog.newTitle") });
  await dialog.getByRole("button", { name: t("strategies.dialog.create") }).click();
  const sections = dialog.getByRole("navigation", { name: t("strategies.form.sections") });
  const buy = sections.getByRole("link", { name: `${t("strategies.allocation.title")}, ${t("strategies.form.hasError")}` });
  await expect(buy).toBeVisible();
  await buy.click();
  await expect(dialog.getByRole("combobox", { name: new RegExp(`^${t("strategies.allocation.basket")}`) })).toBeInViewport();
});
