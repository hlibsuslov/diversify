import { expect, type Page } from "@playwright/test";
import { expectCurrentPage } from "./app.ts";
import { t, tPattern } from "./i18n.ts";

/**
 * The recovery phrase as the word grid shows it, in order. The words start hidden (not in the page at all): this checks
 * that, then presses "Show words" to read them.
 */
export async function words(page: Page): Promise<string[]> {
  await expect(page.getByRole("list", { name: t("wallets.security.seed.gridHiddenLabel") })).toBeVisible();
  await expect(page.getByRole("button", { name: t("wallets.security.seed.written") })).toBeDisabled();
  await page.getByRole("button", { name: t("wallets.security.seed.showWords") }).click();
  const items = page.getByRole("list", { name: t("wallets.security.seed.gridLabel") }).getByRole("listitem");
  await expect(items.first()).toBeVisible();
  return (await items.allInnerTexts()).map((text) => text.trim().split(/\s+/).at(-1) ?? "");
}

/** The three words the backup check asks for, by position ("Word 7" is phrase[6]). */
export async function askedPositions(page: Page): Promise<number[]> {
  const labels = page.getByText(new RegExp(`^${tPattern("wallets.security.seed.word").source}$`));
  await expect(labels).toHaveCount(3);
  return (await labels.allInnerTexts()).map((label) => Number(/\d+/.exec(label)?.[0]));
}

export const wordBox = (page: Page, n: number) => page.getByLabel(t("wallets.security.seed.word", { n }), { exact: true });

/**
 * The setup steps after the first sign-in, the straight way: master password, a new recovery phrase that is written
 * down and checked, no destinations (the instance has none saved yet), no connections of its own, then Home.
 */
export async function finishFirstRun(page: Page, password: string): Promise<void> {
  await expect(page.getByRole("heading", { name: t("auth.vault.createTitle") })).toBeVisible();
  await page.getByLabel(t("auth.vault.masterPassword"), { exact: true }).fill(password);
  await page.getByLabel(t("auth.password.confirm")).fill(password);
  await page.getByRole("checkbox", { name: t("auth.vault.noRecovery") }).check();
  await page.getByRole("button", { name: t("common.continue") }).click();

  await expect(page.getByRole("heading", { name: t("auth.setup.phraseTitle") })).toBeVisible();
  await page.getByRole("button", { name: new RegExp(t("auth.setup.createPhrase")) }).click();
  await page.getByRole("button", { name: t("wallets.security.seed.submitCreate") }).click();
  const phrase = await words(page);
  await page.getByRole("button", { name: t("wallets.security.seed.written") }).click();
  for (const n of await askedPositions(page)) await wordBox(page, n).fill(phrase[n - 1]!);
  await page.getByRole("button", { name: t("wallets.security.seed.confirm") }).click();

  await expect(page.getByRole("heading", { name: t("auth.setup.destinationsTitle") })).toBeVisible();
  // The button reads Skip until saved addresses load and turn it into Continue: decide once they have.
  await expect(page.getByRole("status", { name: t("auth.setup.destinationsLoading") })).toHaveCount(0);
  await page.getByRole("button", { name: t("common.skip") }).click();

  // Nothing of their own saved yet, so the step reads Skip.
  await expect(page.getByRole("heading", { name: t("auth.setup.connectionsTitle") })).toBeVisible();
  await page.getByRole("button", { name: t("common.skip") }).click();
  await expect(page.getByRole("heading", { name: t("auth.setup.doneTitle") })).toBeVisible();
  await page.getByRole("link", { name: t("auth.setup.goHome") }).click();
  await expectCurrentPage(page, "home");
}
