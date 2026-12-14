import type { Locator, Page } from "@playwright/test";
import { expect, test } from "../support/fixtures.ts";
import { t, tPlural } from "../support/i18n.ts";
import { untranslatedKeys } from "../support/untranslated.ts";

// The dev mock's Solana wallet "Solana deposits" (src/dev/mock.ts, mockTokenAccounts): JUP is held and BONK is what its strategy buys,
// so both stay; USDC, RAYD and an airdropped token (symbol unknown) are empty and can be closed; one Token-2022 account holds
// transfer fees the issuer has not collected. The deposits are 2,039,280 lamports on the Token program and 2,074,080 on Token-2022.
const LABEL = "Solana deposits";
const STRATEGY = "Solana majors at $20";
const ALL = "0.00615264"; // 2 x 2,039,280 + 2,074,080 lamports, in SOL
const WITHOUT_RAYD = "0.00411336";

async function openReclaim(page: Page, path = "/wallets"): Promise<Locator> {
  await page.goto(path);
  const actions = page.getByRole("button", { name: t("wallets.card.actions", { label: LABEL }) });
  await expect(actions).toBeVisible();
  await actions.click();
  await page.getByRole("menuitem", { name: t("wallets.reclaim.menu") }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("status", { name: t("wallets.reclaim.loading") })).toHaveCount(0);
  return dialog;
}

const accountBox = (dialog: Locator, symbol: string) =>
  dialog.getByRole("checkbox", { name: new RegExp(`^${t("wallets.reclaim.accountAria", { symbol, address: "" }).trim()}`) });

test("reclaim deposits: only Solana wallets with a key offer it, and the others never do", async ({ page }) => {
  await page.goto("/wallets");
  await page.getByRole("button", { name: t("wallets.card.actions", { label: "Main deposits" }) }).click();
  await expect(page.getByRole("menuitem", { name: t("wallets.card.sendAll") })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: t("wallets.reclaim.menu") })).toHaveCount(0);
});

test("reclaim deposits: the empty accounts are picked, the rest are kept with their reasons, and the deposit comes back to the wallet", async ({ page }) => {
  const dialog = await openReclaim(page, "/wallets?mock=live");

  await test.step("the empty accounts are listed and all picked; what must stay is named and explained", async () => {
    for (const symbol of ["USDC", "RAYD", t("wallets.reclaim.unknownToken")]) await expect(accountBox(dialog, symbol)).toBeChecked();
    await expect(dialog.getByRole("checkbox", { name: t("wallets.reclaim.selectAll") })).toBeChecked();
    await expect(dialog).toContainText(t("wallets.reclaim.selected", { count: 3, total: 3 }));
    await expect(dialog).toContainText(`${ALL} SOL`);
    await expect(dialog).toContainText(t("wallets.reclaim.live"));
    await expect(dialog.getByRole("button", { name: t("wallets.reclaim.submit", { amount: ALL, symbol: "SOL" }) })).toBeEnabled();

    const kept = dialog.locator("details");
    await expect(kept.locator("summary")).toHaveText(t("wallets.reclaim.kept", { count: 3 }));
    await kept.locator("summary").click();
    await expect(kept).toContainText(t("wallets.reclaim.reason.balance"));
    await expect(kept).toContainText(t("wallets.reclaim.reason.strategyNamed", { name: STRATEGY }));
    await expect(kept).toContainText(t("wallets.reclaim.reason.withheld_fees"));
    // Nothing in the dialog asks for an address: the deposit goes to this wallet only.
    await expect(dialog.getByRole("textbox")).toHaveCount(0);
  });

  await test.step("the pick changes what comes back", async () => {
    await accountBox(dialog, "RAYD").uncheck();
    await expect(dialog).toContainText(t("wallets.reclaim.selected", { count: 2, total: 3 }));
    await expect(dialog.getByRole("checkbox", { name: t("wallets.reclaim.selectAll") })).toHaveAttribute("aria-checked", "mixed");
    await expect(dialog.getByRole("button", { name: t("wallets.reclaim.submit", { amount: WITHOUT_RAYD, symbol: "SOL" }) })).toBeEnabled();
    const all = dialog.getByRole("checkbox", { name: t("wallets.reclaim.selectAll") });
    await all.click(); // from a partial pick: everything
    await expect(all).toBeChecked();
    await all.click();
    await expect(all).not.toBeChecked();
    await expect(dialog.getByRole("button", { name: t("wallets.reclaim.menu") })).toBeDisabled();
    await accountBox(dialog, "USDC").check();
    await accountBox(dialog, t("wallets.reclaim.unknownToken")).check();
  });

  await test.step("confirming closes them, and the dialog follows the transaction until it is confirmed", async () => {
    await dialog.getByRole("button", { name: t("wallets.reclaim.submit", { amount: WITHOUT_RAYD, symbol: "SOL" }) }).click();
    const progress = dialog.getByRole("list", { name: t("wallets.reclaim.progress") });
    await expect(progress).toContainText(t("wallets.reclaim.part", { index: 1, total: 1 }));
    await expect(dialog).toContainText(t("wallets.reclaim.done", { amount: WITHOUT_RAYD, symbol: "SOL" }));
    await dialog.getByRole("button", { name: t("common.done") }).click();
    await expect(dialog).toBeHidden();
  });

  await test.step("the wallet holds the coin and only the account left behind can still be closed", async () => {
    await expect(page.locator("[data-slot=card]").filter({ hasText: LABEL }).first()).toContainText("38.604113");
    const again = await openReclaimAgain(page);
    await expect(accountBox(again, "RAYD")).toBeChecked();
    await expect(again.getByRole("checkbox", { name: /^Close the/ })).toHaveCount(1);
    await expect(again).toContainText(t("wallets.reclaim.selected", { count: 1, total: 1 }));
  });
});

async function openReclaimAgain(page: Page): Promise<Locator> {
  await page.getByRole("button", { name: t("wallets.card.actions", { label: LABEL }) }).click();
  await page.getByRole("menuitem", { name: t("wallets.reclaim.menu") }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("status", { name: t("wallets.reclaim.loading") })).toHaveCount(0);
  return dialog;
}

test("reclaim deposits: in paper mode the close is only simulated and the accounts stay", async ({ page }) => {
  const dialog = await openReclaim(page);
  await expect(dialog).toContainText(t("wallets.reclaim.paper"));
  await dialog.getByRole("button", { name: t("wallets.reclaim.submit", { amount: ALL, symbol: "SOL" }) }).click();
  await expect(dialog).toContainText(t("wallets.reclaim.paperDone"));
  await dialog.getByRole("button", { name: t("common.done") }).click();

  const again = await openReclaimAgain(page);
  await expect(again).toContainText(t("wallets.reclaim.selected", { count: 3, total: 3 }));
});

test("reclaim deposits: the Ukrainian panel says the same, in Ukrainian", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("diversify-locale", "uk"));
  await page.goto("/wallets");
  await page.getByRole("button", { name: t("wallets.card.actions", { label: LABEL }, "uk") }).click();
  await page.getByRole("menuitem", { name: t("wallets.reclaim.menu", undefined, "uk") }).click();
  const dialog = page.getByRole("dialog", { name: t("wallets.reclaim.title", { label: LABEL }, "uk") });
  await expect(dialog).toContainText(t("wallets.reclaim.selected", { count: 3, total: 3 }, "uk"));
  await expect(dialog).toContainText(t("wallets.reclaim.paper", undefined, "uk"));
  await expect(dialog).toContainText(tPlural("wallets.reclaim.transactions", 1, undefined, "uk"));
  expect(await untranslatedKeys(page), "untranslated in the reclaim window").toEqual([]);
});
