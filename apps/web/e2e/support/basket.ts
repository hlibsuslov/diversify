import { expect, type Locator, type Page } from "@playwright/test";
import { t, tPattern, tPlural } from "./i18n.ts";

/** Where a row locator came from, so that `pickToken` can add the row when the basket has no such row yet. */
const ROWS = new WeakMap<Locator, { dialog: Locator; n: number }>();

/** One token row of the basket editor, found by its weight box ("Weight of row 2, percent"). */
export function basketRow(dialog: Locator, n: number): Locator {
  const row = dialog.getByRole("listitem").filter({ has: dialog.page().getByLabel(t("baskets.dialog.rowWeightPercent", { n }), { exact: true }) });
  ROWS.set(row, { dialog, n });
  return row;
}

/** Finds a token by its symbol in a picker that takes one token, and takes it. */
async function pickOne(page: Page, title: string, symbol: string): Promise<void> {
  const picker = page.getByRole("dialog", { name: title, exact: true });
  await picker.getByRole("combobox", { name: t("pickers.dialog.search") }).fill(symbol);
  await pickerOption(picker, symbol).click();
  await expect(picker).toBeHidden();
}

/**
 * Puts a token in a row of the basket editor (a locator from `basketRow`), by its symbol: through "Choose token" in a row that
 * waits for one, through "Replace…" in a row that holds one, and through "Add tokens…" when the basket has no such row yet (a
 * new basket starts without rows; tokens are then picked in the order of their rows).
 */
export async function pickToken(page: Page, row: Locator, symbol: string): Promise<void> {
  const from = ROWS.get(row);
  if (!from) throw new Error("pickToken takes a row from basketRow(dialog, n)");
  const choose = row.getByRole("button", { name: t("baskets.dialog.chooseToken"), exact: true });
  // "Add tokens…" is there with rows and without: once it shows, the rows that exist are drawn.
  await expect(from.dialog.getByRole("button", { name: t("baskets.dialog.addToken") }).first()).toBeVisible();
  if ((await row.count()) === 0) {
    await addTokens(page, from.dialog, [symbol]);
  } else if ((await choose.count()) > 0) {
    await choose.click();
    await pickOne(page, t("baskets.dialog.chooseToken"), symbol);
  } else {
    await row.getByRole("button", { name: tPattern("baskets.dialog.rowActions") }).click();
    await page.getByRole("menuitem", { name: t("baskets.editor.replace") }).click();
    await pickOne(page, t("baskets.dialog.chooseToken"), symbol);
  }
  await expect(row).toContainText(symbol);
}

/** Opens a row's details (where it is bought, the cost of one buy, its fallbacks, the token) and returns them. `name`: what the row holds. */
export async function openRow(dialog: Locator, name: string): Promise<Locator> {
  const expander = dialog.getByRole("button", { name: t("baskets.editor.details", { name }), exact: true });
  if ((await expander.getAttribute("aria-expanded")) !== "true") await expander.click();
  const details = dialog.getByRole("region", { name: t("baskets.editor.details", { name }), exact: true });
  await expect(details).toBeVisible();
  return details;
}

/** A row's One buy cell, by what the row holds: its text is the row's one line ("Deep · 0.35%", "Fee needs a $25+ buy"). */
export function rowStatus(dialog: Locator, name: string): Locator {
  return dialog.getByRole("button", { name: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}: `) }).and(dialog.getByTestId("row-status"));
}

/** Sets a weight the way a person types it: the box commits on Enter. */
export async function setWeight(dialog: Locator, n: number, percent: string): Promise<void> {
  const box = dialog.getByLabel(t("baskets.dialog.rowWeightPercent", { n }), { exact: true });
  await box.fill(percent);
  await box.press("Enter");
}

export function weightOf(dialog: Locator, n: number): Locator {
  return dialog.getByLabel(t("baskets.dialog.rowWeightPercent", { n }), { exact: true });
}

/** The pin of a row, by what the row holds (a token symbol, or "Stablecoins"): pressed while the row keeps its share. */
export function pinOf(dialog: Locator, name: string): Locator {
  return dialog.getByRole("button", { name: t("baskets.dialog.pin", { name }), exact: true });
}

/** Removes a row through its "More for …" menu; `removeLabel` is the menu item's name. */
export async function removeRow(dialog: Locator, name: string, removeLabel: string): Promise<void> {
  await dialog.getByRole("button", { name: t("baskets.dialog.rowActions", { name }), exact: true }).click();
  await dialog.page().getByRole("menuitem", { name: removeLabel }).click();
}

/** The token picker dialog the basket editor opens with "Add tokens…". */
export function tokenPicker(page: Page): Locator {
  return page.getByRole("dialog", { name: t("pickers.dialog.title") });
}

/** A row of the token picker by its symbol: the row's name starts with it. */
export function pickerOption(picker: Locator, symbol: string): Locator {
  return picker.getByRole("option", { name: new RegExp(`^${symbol.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} `) });
}

/** Adds tokens to the basket through the token picker: each found by its symbol, all added in one go. */
export async function addTokens(page: Page, dialog: Locator, symbols: readonly string[]): Promise<void> {
  await dialog
    .getByRole("button", { name: t("baskets.dialog.addToken") })
    .first()
    .click();
  const picker = tokenPicker(page);
  const search = picker.getByRole("combobox", { name: t("pickers.dialog.search") });
  for (const symbol of symbols) {
    await search.fill(symbol);
    const option = pickerOption(picker, symbol);
    await option.click();
    await expect(option).toHaveAttribute("aria-selected", "true");
  }
  await picker.getByRole("button", { name: tPlural("pickers.dialog.add", symbols.length) }).click();
  await expect(picker).toBeHidden();
}

/** Adds the stablecoin share from the toolbar ("Stablecoin share"; "Keep a share in stablecoins" in the window before the toolbar). */
export async function addStableShare(dialog: Locator): Promise<void> {
  await dialog
    .getByRole("button", { name: t("baskets.editor.stableShare") })
    .or(dialog.getByRole("button", { name: t("baskets.dialog.addStable") }))
    .click();
}

/**
 * "Other network…" in a row's menu (the row from `basketRow`): a row that waits for its token moves there at once, one that holds
 * a token opens the token choice on that network ("Choose token") and keeps its own until one is picked.
 */
export async function chooseNetwork(row: Locator, chain: string): Promise<void> {
  const page = row.page();
  await row.getByRole("button", { name: tPattern("baskets.dialog.rowActions") }).click();
  await page.getByRole("menuitem", { name: t("baskets.editor.otherNetwork") }).click();
  await page.getByRole("menuitem", { name: chain, exact: true }).click();
}
