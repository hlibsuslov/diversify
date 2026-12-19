import type { Page } from "@playwright/test";
import { goTo } from "../support/app.ts";
import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

// The dev mock's strategies (src/dev/mock-data.ts): "Daily BNB DeFi" runs alone on "BSC deposits" (BNB and CAKE),
// "Solana majors at $20" alone on "Solana deposits", and two strategies share "Main deposits".

// A strategy money went through is closed (archived with its history), never deleted.

/** Opens the close question of a strategy from its card's menu. */
async function askToDelete(page: Page, name: string) {
  await page.getByRole("button", { name: t("strategies.card.more", { name }) }).click();
  await page.getByRole("menuitem", { name: new RegExp(`^${t("strategies.card.close")}`) }).click();
  const dialog = page.getByRole("alertdialog", { name: t("strategies.close.title", { name }) });
  await expect(dialog).toBeVisible();
  return dialog;
}

const choice = (dialog: ReturnType<Page["getByRole"]>, key: "fundsSweep" | "fundsKeep") =>
  dialog.getByRole("radiogroup", { name: t("strategies.list.fundsChoice") }).getByRole("radio", { name: new RegExp(`^${t(`strategies.list.${key}`)}`) });

test("closing a strategy whose address holds funds asks first; sweep opens Send from that address after closing", async ({ page }) => {
  await page.goto("/strategies");
  const dialog = await askToDelete(page, "Daily BNB DeFi");
  await expect(dialog.getByText(t("strategies.list.fundsLeft", { label: "BSC deposits", assets: "BNB, CAKE" }))).toBeVisible();
  await expect(dialog.getByText(t("strategies.close.holdings"))).toBeVisible();
  const confirm = dialog.getByRole("button", { name: t("strategies.close.confirm") });
  await expect(confirm).toBeDisabled();

  await choice(dialog, "fundsSweep").click();
  await confirm.click();
  await expect(page.getByText(t("strategies.close.archived", { name: "Daily BNB DeFi" }))).toBeVisible();
  await expect(page.getByRole("button", { name: t("strategies.card.more", { name: "Daily BNB DeFi" }) })).toHaveCount(0);

  const send = page.getByRole("dialog", { name: t("wallets.transfer.title", { label: "BSC deposits" }) });
  await expect(send.getByText(t("wallets.transfer.sweepNote"))).toBeVisible();
  await send.getByRole("button", { name: t("wallets.transfer.next"), exact: true }).click();
  // No strategy is left on BNB Chain: only the saved address is offered, never the unassigned index-0 wallet.
  await expect(send.getByRole("list", { name: t("wallets.transfer.ownWallets") })).toHaveCount(0);
  const to = send.getByRole("radiogroup", { name: t("wallets.transfer.to") }).getByRole("radio");
  await expect(to).toHaveCount(1);
  await expect(send.getByRole("list", { name: t("wallets.transfer.addressBook") }).getByRole("radio")).toContainText("BNB hardware wallet");
});

test("keep: the closed strategy's address shows under Closed strategies with its funds, never as unassigned", async ({ page }) => {
  await page.goto("/strategies");
  const dialog = await askToDelete(page, "Solana majors at $20");
  await choice(dialog, "fundsKeep").click();
  await dialog.getByRole("button", { name: t("strategies.close.confirm") }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  // In-app navigation: a reload would start the dev mock over.
  await goTo(page, "wallets");
  const closed = page.getByRole("region", { name: t("wallets.groups.closed") });
  const card = closed.locator("[data-slot=card]").filter({ has: page.locator("[data-slot=card-title]", { hasText: "Solana deposits" }) });
  await expect(card).toBeVisible();
  await expect(card.getByText("JUP")).toBeVisible();
  await expect(card.getByText(t("wallets.card.roleArchived"), { exact: true })).toBeVisible();
  await expect(card.getByRole("button", { name: t("wallets.card.attachAria", { label: "Solana deposits" }) })).toHaveCount(0);
  await expect(
    page.getByRole("region", { name: t("wallets.groups.unassigned") }).locator("[data-slot=card-title]", { hasText: "Solana deposits" }),
  ).toHaveCount(0);
});

test("a wallet another strategy still uses is not asked about", async ({ page }) => {
  await page.goto("/strategies");
  const dialog = await askToDelete(page, "Forward blue chips to cold storage");
  await expect(dialog.getByRole("radiogroup", { name: t("strategies.list.fundsChoice") })).toHaveCount(0);
  await dialog.getByRole("button", { name: t("strategies.close.confirm") }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("button", { name: t("strategies.card.more", { name: "Weekly rotation from ETH and USDC" }) })).toBeVisible();
});

test("the pot can move to another strategy on the same wallet; the closed one is listed under Archived", async ({ page }) => {
  await page.goto("/strategies");
  const dialog = await askToDelete(page, "Weekly rotation from ETH and USDC");
  const where = dialog.getByRole("radiogroup", { name: t("strategies.close.potChoice") });
  await where.getByRole("radio", { name: new RegExp(`^${t("strategies.close.transfer", { name: "Forward blue chips to cold storage" })}`) }).click();
  await dialog.getByRole("button", { name: t("strategies.close.confirm") }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("button", { name: t("strategies.card.more", { name: "Weekly rotation from ETH and USDC" }) })).toHaveCount(0);

  await page.getByRole("button", { name: t("strategies.archive.show", { count: 2 }) }).click();
  await expect(page.getByRole("list", { name: t("strategies.archive.title") })).toContainText("Weekly rotation from ETH and USDC");
});
