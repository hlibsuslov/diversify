import type { Page } from "@playwright/test";
import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

// A strategy that takes deposits on a network it buys nothing on: chosen with its deposits, its address shown beside the main one.

const next = (section: string) => t("strategies.form.next", { section });
const field = (page: Page) => page.getByTestId("deposit-chains");
const noSideScroll = (page: Page) => expect.poll(() => page.getByRole("dialog").evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);

for (const width of [360, 1280]) {
  test(`a new strategy on Solana fed on BNB Chain (${width} px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/strategies");
    await page
      .getByRole("button", { name: t("home.brief.newStrategy") })
      .first()
      .click();
    const dialog = page.getByRole("dialog", { name: t("strategies.dialog.newTitle") });
    await dialog.getByRole("textbox", { name: t("strategies.advanced.name") }).fill("Fed on BNB");
    await dialog.getByRole("button", { name: next(t("strategies.source.title")) }).click();
    await dialog.getByRole("combobox", { name: t("strategies.source.network") }).click();
    await page.getByRole("option", { name: "Solana", exact: true }).click();
    const bnb = field(page).getByRole("checkbox", { name: "BNB Chain" });
    await expect(bnb).not.toBeChecked();
    await bnb.focus();
    await page.keyboard.press("Space");
    await expect(bnb).toBeChecked();
    await expect(field(page)).toContainText(t("strategies.source.alsoHelp", { chain: "Solana" }));
    await expect(field(page)).toContainText(t("strategies.source.alsoGas", { coins: "BNB" }));
    await noSideScroll(page);
    await dialog.getByRole("button", { name: next(t("strategies.allocation.title")) }).click();
    await dialog.getByRole("combobox", { name: new RegExp(`^${t("strategies.allocation.basket")}`) }).click();
    await page.getByRole("option").first().click();
    await dialog.getByRole("button", { name: next(t("strategies.timing.label")) }).click();
    await dialog.getByRole("button", { name: next(t("strategies.destination.title")) }).click();
    await dialog.getByRole("radio", { name: t("strategies.destination.hold") }).click();
    await dialog.getByRole("button", { name: next(t("strategies.wizard.review")) }).click();
    await expect(dialog.getByRole("list", { name: t("strategies.wizard.review") })).toContainText(t("strategies.source.alsoOn", { chains: "BNB Chain" }));
    await dialog.getByRole("button", { name: t("strategies.dialog.create") }).click();

    const saved = page.getByRole("dialog", { name: "Fed on BNB" });
    await saved.getByRole("tab", { name: t("strategies.dialog.tabDeposit") }).click();
    await expect(saved.getByRole("region", { name: "Solana", exact: true })).toBeVisible();
    const card = saved.getByRole("region", { name: "BNB Smart Chain", exact: true });
    await expect(card).toBeVisible();
    // Moves are on: it says where the money goes, not that it stays.
    await expect(card).toContainText(/^.*\$5 (at a time|moves to Solana)/);
    await noSideScroll(page);
  });
}

test("added to a saved strategy, saving turns its moves on without a second question", async ({ page }) => {
  const name = "Daily stocks and blue chips";
  await page.goto("/strategies");
  await page.getByRole("button", { name, exact: true }).click();
  const dialog = page.getByRole("dialog", { name });
  await dialog.getByRole("tab", { name: t("strategies.dialog.tabSettings") }).click();
  await field(page).getByRole("checkbox", { name: "BNB Chain" }).click();
  await dialog.getByRole("button", { name: t("strategies.dialog.saveChanges") }).click();
  await expect(page.getByText(t("strategies.dialog.updated"))).toBeVisible();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await page.getByRole("button", { name, exact: true }).click();
  await dialog.getByRole("tab", { name: t("strategies.dialog.tabSettings") }).click();
  await expect(field(page).getByRole("checkbox", { name: "BNB Chain" })).toBeChecked();
  await expect(dialog.getByTestId("lane-transfers-switch").getByRole("radio", { name: t("strategies.send.move") })).toBeChecked();
});
