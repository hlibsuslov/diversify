import type { Page } from "@playwright/test";
import { expect, test } from "../support/fixtures.ts";
import { t, tPlural } from "../support/i18n.ts";

// A strategy on two chains that doesn't move money says how much to send to each; on one chain none of it shows.

const LANES = "Gold and Visa across chains";

async function openDeposit(page: Page, name: string, flags: string) {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto(`/strategies?mock=${flags}`);
  await page.getByRole("button", { name, exact: true }).click();
  const dialog = page.getByRole("dialog", { name });
  await dialog.getByRole("tab", { name: t("strategies.dialog.tabDeposit") }).click();
  return dialog;
}

test("moves off: each chain's card says how much to send, for the amount chosen", async ({ page }) => {
  const dialog = await openDeposit(page, LANES, "small,small-off");
  const card = (chain: string, usd: string) => dialog.getByRole("heading", { name: t("strategies.send.card", { chain, usd }) });
  await expect(dialog.getByRole("heading", { name: t("strategies.send.title") })).toBeVisible();
  await expect(card("Solana", "$3.50")).toBeVisible();
  // The minimum deposit is $2: $1.50 would be set aside, so it is never proposed.
  await expect(card("BNB Smart Chain", "$1.50")).toHaveCount(0);
  await expect(card("BNB Smart Chain", "$3.00")).toBeVisible();
  await expect(dialog.getByText(tPlural("strategies.send.every", 2, { min: "$2.00" }), { exact: true })).toBeVisible();
  await dialog.getByRole("radio", { name: "$10" }).click();
  await expect(card("Solana", "$7.00")).toBeVisible();
  await expect(card("BNB Smart Chain", "$3.00")).toBeVisible();
  await expect(dialog.getByText(tPlural("strategies.send.every", 2, { min: "$2.00" }), { exact: true })).toHaveCount(0);
  await dialog.getByRole("radio", { name: t("strategies.send.other") }).click();
  await dialog.getByRole("textbox", { name: t("strategies.send.otherLabel") }).fill("20");
  await expect(card("Solana", "$14.00")).toBeVisible();
  await expect.poll(() => dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
});

test("moves on: one send to either address, no amounts", async ({ page }) => {
  const dialog = await openDeposit(page, LANES, "small");
  await expect(dialog.getByText(t("strategies.send.one"), { exact: true })).toBeVisible();
  await expect(dialog.getByRole("radio", { name: "$10" })).toHaveCount(0);
});

test("one chain shows none of it", async ({ page }) => {
  const dialog = await openDeposit(page, "Weekly rotation from ETH and USDC", "small,small-off");
  await expect(dialog.getByRole("button", { name: t("explorer.copyAddress") })).toBeVisible();
  await expect(dialog.getByRole("heading", { name: t("strategies.send.title") })).toHaveCount(0);
  await expect(dialog.getByText(t("strategies.send.one"), { exact: true })).toHaveCount(0);
});
