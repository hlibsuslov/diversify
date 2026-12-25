import type { Page } from "@playwright/test";
import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

const field = (page: Page) => page.getByLabel(t("settings.terminal.code"));
const at = (page: Page) => field(page).evaluate((el: HTMLInputElement) => [el.selectionStart, el.selectionEnd]);
// Forced: the real field lies over the cells and takes the click.
const cell = (page: Page, n: number) => page.locator(`#terminal [data-cell="${n}"]`);
const paste = (page: Page, text: string) =>
  field(page).evaluate((el, text) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text", text);
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
  }, text);

test("code input: one character is mended without retyping the rest, and a wrong key takes nothing away", async ({ page, consoleGuard }) => {
  consoleGuard.allow(/404/);
  await page.goto("/settings/account");
  await field(page).click();
  // On the Ukrainian layout: the keys B C D F, then a vowel no code has.
  await page.keyboard.type("исваa");
  await expect(field(page)).toHaveValue("BCDF");
  await expect(page.getByText(t("common.code.onlyLetters"))).toBeVisible();
  await page.keyboard.type("ghjz");
  await expect(page.getByText(t("settings.terminal.unknownCode"))).toBeVisible();
  // Refused: all of it is selected, a click stands on one character.
  await expect.poll(() => at(page)).toEqual([0, 8]);
  await page.keyboard.type("a");
  await expect(field(page)).toHaveValue("BCDFGHJZ");
  await cell(page, 2).click({ force: true });
  await expect.poll(() => at(page)).toEqual([2, 3]);
  await page.keyboard.type("a");
  await expect(field(page)).toHaveValue("BCDFGHJZ");
  await expect.poll(() => at(page)).toEqual([2, 3]);
  // The same character typed again goes on to the next one, and nothing is looked up while there may be more to change.
  await page.keyboard.type("d");
  await expect.poll(() => at(page)).toEqual([3, 4]);
  await page.keyboard.press("End");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.type("k");
  await expect(field(page)).toHaveValue("BCDFGHJK");
  // Mended, it goes by itself too: no button to press.
  await expect(page.getByRole("button", { name: t("settings.terminal.next") })).toHaveCount(0);
  await expect(page.getByRole("dialog")).toContainText("BCDF-GHJK");
  // Closed without a yes: the code waits for another try.
  await page.keyboard.press("Escape");
  await expect(field(page)).toHaveValue("BCDFGHJK");
  await expect(page.getByRole("button", { name: t("settings.terminal.next") })).toBeVisible();
});

test("code input: Backspace goes back through the code, Clear empties it", async ({ page }) => {
  await page.goto("/settings/account");
  await field(page).click();
  await page.keyboard.type("bcdfgh");
  await cell(page, 3).click({ force: true });
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Backspace");
  await expect(field(page)).toHaveValue("BCGH");
  await page
    .locator("#terminal")
    .getByRole("button", { name: t("common.code.clear") })
    .click();
  await expect(field(page)).toHaveValue("");
  await expect(field(page)).toBeFocused();
});

test("code input: the whole line from the terminal can be pasted, anything else is left out", async ({ page }) => {
  await page.goto("/settings/account");
  await field(page).click();
  await page.keyboard.type("bc");
  await paste(page, "correct horse battery");
  await expect(field(page)).toHaveValue("BC");
  await paste(page, "Open http://box:8787/settings/account#terminal=BCDF-GHJK to go on");
  await expect(page.getByRole("dialog")).toContainText("owner@laptop");
});
