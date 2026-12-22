import type { Page } from "@playwright/test";
import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

// A second chain reaching a one-chain strategy: one question before the save, and nothing saved on Cancel.

const NAME = "Daily stocks and blue chips";

/** Points the one-chain strategy at the basket on three chains and presses Save. */
async function saveWithBasket(page: Page, name = NAME, basket = /^Gold and Visa/) {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto("/strategies");
  await page.getByRole("button", { name, exact: true }).click();
  const dialog = page.getByRole("dialog", { name });
  await dialog.getByRole("tab", { name: t("strategies.dialog.tabSettings") }).click();
  await dialog.getByRole("combobox", { name: t("strategies.form.sections") }).selectOption("allocation");
  await dialog.getByRole("combobox", { name: new RegExp(`^${t("strategies.allocation.basket")}`) }).click();
  await page.getByRole("option", { name: basket }).click();
  await dialog.getByRole("button", { name: t("strategies.dialog.saveChanges") }).click();
  return page.getByRole("alertdialog");
}

async function deposit(page: Page) {
  await page.getByRole("button", { name: NAME, exact: true }).click();
  const dialog = page.getByRole("dialog", { name: NAME });
  await dialog.getByRole("tab", { name: t("strategies.dialog.tabDeposit") }).click();
  return dialog;
}

for (const [answer, seen] of [
  ["strategies.send.own", "strategies.send.title"],
  ["strategies.send.move", "strategies.send.one"],
] as const) {
  test(`asked once before saving, and the answer "${t(answer)}" is stored`, async ({ page }) => {
    const ask = await saveWithBasket(page);
    await expect(ask).toContainText(t("strategies.send.newChain", { chain: "Solana, BNB Chain", name: NAME }));
    await expect.poll(() => ask.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    await expect(ask.getByRole("button", { name: t("strategies.send.own") })).toBeFocused();
    await ask.getByRole("button", { name: t(answer) }).click();
    await expect(page.getByText(t("strategies.dialog.updated"))).toBeVisible();
    const dialog = await deposit(page);
    await expect(dialog.getByText(t(seen), { exact: true })).toBeVisible();
  });
}

test("Cancel saves nothing", async ({ page }) => {
  const ask = await saveWithBasket(page);
  await ask.getByRole("button", { name: t("common.cancel") }).click();
  await expect(ask).toHaveCount(0);
  await expect(page.getByRole("dialog", { name: NAME })).toBeVisible();
  await expect(page.getByText(t("strategies.dialog.updated"))).toHaveCount(0);
});

test("a strategy already on several chains is not asked", async ({ page }) => {
  await saveWithBasket(page, "Gold and Visa across chains", /^Blue chips/);
  await expect(page.getByText(t("strategies.dialog.updated"))).toBeVisible();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
});
