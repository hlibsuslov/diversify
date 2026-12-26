import { goTo } from "../support/app.ts";
import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

// ADR 0029, on the dev mock: "Old ETH accumulation" is archived, bought BTC and ETH long ago and shared "Main deposits".

const OLD = "Old ETH accumulation";

test("an archived strategy is deleted; what it bought stays in the portfolio, whose filter still has it", async ({ page }) => {
  await page.goto("/portfolio");
  const filter = page.getByRole("combobox", { name: t("portfolio.strategyLabel") });
  const total = page.getByText(t("portfolio.worthNow"), { exact: true }).locator("xpath=following-sibling::p[1]");
  const everything = (await total.textContent()) ?? "";
  await filter.click();
  await page.getByRole("option", { name: t("portfolio.closed", { name: OLD }) }).click();
  await expect(total).not.toHaveText(everything);
  const before = await total.textContent();

  await goTo(page, "strategies");
  await page.getByRole("button", { name: t("strategies.archive.show", { count: 1 }) }).click();
  await page.getByRole("button", { name: t("common.deleteNamed", { name: OLD }) }).click();
  const dialog = page.getByRole("alertdialog", { name: t("strategies.list.deleteTitle", { name: OLD }) });
  await expect(dialog.getByText(t("common.historyKept"))).toBeVisible();
  await dialog.getByRole("button", { name: t("strategies.list.deleteConfirm") }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText(OLD)).toHaveCount(0);

  await goTo(page, "portfolio");
  await filter.click();
  await page.getByRole("option", { name: t("portfolio.deleted", { name: OLD }) }).click();
  await expect(total).toHaveText(before ?? "");
});

test("a wallet or basket in use can't be deleted, and the dialog says by which strategy", async ({ page }) => {
  await page.goto("/wallets");
  await page.getByRole("button", { name: t("wallets.card.actions", { label: "Solana deposits" }) }).click();
  await page.getByRole("menuitem", { name: t("strategies.card.delete") }).click();
  const dialog = page.getByRole("alertdialog", { name: t("wallets.card.deleteTitle", { label: "Solana deposits" }) });
  await expect(dialog.getByText(t("wallets.card.deleteUsed", { names: "Solana majors at $20" }))).toBeVisible();
  await expect(dialog.getByRole("button", { name: t("wallets.card.deleteConfirm") })).toBeDisabled();
  await expect(dialog.getByRole("checkbox")).toHaveCount(0);
});

test("history is erased only after the owner turned keeping it off, and the dialog says so", async ({ page }) => {
  await page.goto("/settings/trading");
  const keep = page.getByRole("switch", { name: t("settings.history.label") });
  await expect(keep).toBeChecked();
  await keep.click();
  await page
    .getByRole("alertdialog", { name: t("settings.history.confirmTitle") })
    .getByRole("button", { name: t("settings.history.confirmLabel") })
    .click();
  await expect(keep).not.toBeChecked();

  await goTo(page, "strategies");
  await page.getByRole("button", { name: t("strategies.archive.show", { count: 1 }) }).click();
  await page.getByRole("button", { name: t("common.deleteNamed", { name: OLD }) }).click();
  const dialog = page.getByRole("alertdialog", { name: t("strategies.list.deleteTitle", { name: OLD }) });
  await expect(dialog.getByText(t("common.historyErased"))).toBeVisible();
  await dialog.getByRole("button", { name: t("strategies.list.deleteConfirm") }).click();
  await expect(dialog).toBeHidden();
  await goTo(page, "portfolio");
  await page.getByRole("combobox", { name: t("portfolio.strategyLabel") }).click();
  await expect(page.getByRole("option", { name: new RegExp(OLD) })).toHaveCount(0);
});
