import { expect, type Locator, type Page } from "@playwright/test";
import { t, tPlural } from "./i18n.ts";

/** One token row of the basket editor, found by its weight box ("Weight of row 2, percent"). */
export function basketRow(dialog: Locator, n: number): Locator {
  return dialog.getByRole("listitem").filter({ has: dialog.page().getByLabel(t("baskets.dialog.rowWeightPercent", { n }), { exact: true }) });
}

/** Picks a token in a row of the basket editor by its symbol. */
export async function pickToken(page: Page, row: Locator, symbol: string): Promise<void> {
  // The picker shows "Choose token" or the chosen symbol and has no label of its own; it is the row's only combobox.
  await row.getByRole("combobox").click();
  const list = page.getByRole("listbox");
  await list.getByRole("option", { name: new RegExp(`^${symbol} `) }).click();
  await expect(row.getByRole("combobox")).toContainText(symbol);
  // The list fades out; the next picker must not find its options still there.
  await expect(list).toHaveCount(0);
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

/** The line under the weights that says what is allocated, what is left or how far over ("Allocated 90% · 10% left"). */
export function allocation(dialog: Locator): Locator {
  // The editor's only live status while nothing is being saved (the Save button's spinner is one too).
  return dialog.getByRole("status");
}

/** One of the buttons that bring the weights to 100%: Fill the rest, Scale to 100%, Keep the rest in stablecoins. */
export function weightFix(dialog: Locator, key: "fillRest" | "scaleTo100" | "keepRestStable"): Locator {
  return dialog.getByRole("group", { name: t("baskets.dialog.fixes") }).getByRole("button", { name: t(`baskets.dialog.${key}`) });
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
  await dialog.getByRole("button", { name: t("baskets.dialog.addToken") }).click();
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
