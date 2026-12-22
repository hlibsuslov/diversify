import type { Locator, Page } from "@playwright/test";
import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

// A new strategy on two chains: the owner sends to each by default, and may ask for the moves instead.

const next = (section: string) => t("strategies.form.next", { section });

async function toBuy(page: Page, basket: RegExp): Promise<Locator> {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto("/strategies");
  await page
    .getByRole("button", { name: t("home.brief.newStrategy") })
    .first()
    .click();
  const dialog = page.getByRole("dialog", { name: t("strategies.dialog.newTitle") });
  await dialog.getByRole("textbox", { name: t("strategies.advanced.name") }).fill("Two chains");
  await dialog.getByRole("button", { name: next(t("strategies.source.title")) }).click();
  await dialog.getByRole("button", { name: next(t("strategies.allocation.title")) }).click();
  await dialog.getByRole("combobox", { name: new RegExp(`^${t("strategies.allocation.basket")}`) }).click();
  await page.getByRole("option", { name: basket }).click();
  return dialog;
}

const move = (dialog: Locator) => dialog.getByRole("checkbox", { name: t("strategies.send.move") });

test("two chains: how much to send to each, moves offered and off, and the choice is saved", async ({ page }) => {
  const dialog = await toBuy(page, /^Gold and Visa/);
  const off = dialog.getByText(t("strategies.send.off", { usd: "$5" }));
  await expect(off).toBeVisible();
  await expect(move(dialog)).not.toBeChecked();
  await move(dialog).focus();
  await page.keyboard.press("Space");
  await expect(move(dialog)).toBeChecked();
  // Moved for the owner: no "send to each chain" left to contradict it.
  await expect(off).toHaveCount(0);
  await expect.poll(() => dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);

  await dialog.getByRole("button", { name: next(t("strategies.timing.label")) }).click();
  await dialog.getByRole("button", { name: next(t("strategies.destination.title")) }).click();
  await dialog.getByRole("radio", { name: t("strategies.destination.hold") }).click();
  await dialog.getByRole("button", { name: next(t("strategies.wizard.review")) }).click();
  await expect(dialog.getByRole("list", { name: t("strategies.wizard.review") })).toContainText(t("strategies.send.moved"));
  await dialog.getByRole("button", { name: t("strategies.dialog.create") }).click();
  const saved = page.getByRole("dialog", { name: "Two chains" });
  await saved.getByRole("tab", { name: t("strategies.dialog.tabDeposit") }).click();
  await expect(saved.getByText(t("strategies.send.one"), { exact: true })).toBeVisible();
});

test("one chain: no choice and no amounts", async ({ page }) => {
  const dialog = await toBuy(page, /^Blue chips/);
  await expect(move(dialog)).toHaveCount(0);
  await expect(dialog.getByText(t("strategies.send.off", { usd: "$5" }))).toHaveCount(0);
});

test("two chains: the moves are told in the engine's figures", async ({ page }) => {
  await page.goto("/strategies?mock=small");
  await page
    .getByRole("button", { name: t("home.brief.newStrategy") })
    .first()
    .click();
  const dialog = page.getByRole("dialog", { name: t("strategies.dialog.newTitle") });
  await dialog.getByRole("textbox", { name: t("strategies.advanced.name") }).fill("Small buys");
  await dialog.getByRole("button", { name: next(t("strategies.source.title")) }).click();
  await dialog.getByRole("combobox", { name: t("strategies.source.network") }).click();
  await page.getByRole("option", { name: "Solana", exact: true }).click();
  await dialog.getByRole("button", { name: next(t("strategies.allocation.title")) }).click();
  await dialog.getByRole("combobox", { name: new RegExp(`^${t("strategies.allocation.basket")}`) }).click();
  await page.getByRole("option", { name: /^Gold and Visa/ }).click();
  await expect(dialog.getByText(t("strategies.send.off", { usd: "$5" }), { exact: true })).toBeVisible();
  await expect(dialog.getByText("$3.50", { exact: true })).toBeVisible();
  await expect(dialog.getByText("$1.50", { exact: true })).toBeVisible();
  await expect(move(dialog)).toHaveAccessibleDescription(/^Send \$5 once\. \$1\.50 for BNB Chain waits for about \d+ deposits, then moves for about (\$|< \$)/);
});
