import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

// #63: a basket that spans chains can be read by chain in its editor: the engine's chain for each asset with its reason, each chain's
// share and what moving it costs. A view only: nothing in it edits a weight or picks a chain (ADR 0002).

test("basket editor: By chain groups the assets by the engine's chain, read-only", async ({ page }) => {
  await page.goto("/strategies/baskets");
  await page.getByRole("button", { name: t("baskets.card.edit", { name: "Gold and Visa" }) }).click();
  const dialog = page.getByRole("dialog", { name: t("baskets.dialog.editTitle") });
  const view = dialog.getByRole("radiogroup", { name: t("baskets.byChain.view") });
  await view.getByRole("radio", { name: t("baskets.byChain.byChain") }).click();

  const byChain = dialog.getByTestId("basket-by-chain");
  const chains = byChain.locator(":scope > ul > li");
  await expect(chains).toHaveCount(4);
  await expect(chains.nth(0)).toContainText(/Ethereum\s*55%/);
  await expect(chains.nth(0)).toContainText(t("baskets.byChain.home"));
  await expect(chains.nth(1)).toContainText(/Solana\s*30%/);
  await expect(chains.nth(2)).toContainText(/BNB Chain\s*10%/);
  await expect(chains.nth(3)).toContainText(t("baskets.byChain.cash"));
  // Each other chain's share is priced on the routes the lane funder runs (Relay), never as a move that happens now.
  await expect(chains.nth(1)).toContainText(/~(< )?\$[\d.]+ \([\d.]+%\) to move/);
  await expect(chains.nth(1)).not.toContainText(t("baskets.byChain.planOnly"));
  const deposit = dialog.getByTestId("by-chain-deposit");
  await expect(deposit).toContainText("batch arriving on Ethereum");
  await expect(deposit).toContainText("is owed to other chains");
  await expect(deposit).toContainText(t("baskets.byChain.switches"));
  // Nothing to edit here: no sliders, no weight inputs, no chain picker.
  await expect(dialog.getByRole("slider").first()).toBeHidden();
  await expect(byChain.getByRole("textbox")).toHaveCount(0);
  await expect(dialog.getByText(t("baskets.byChain.engine"))).toBeVisible();

  await view.getByRole("radio", { name: t("baskets.byChain.list") }).click();
  await expect(byChain).toBeHidden();
  await expect(dialog.getByRole("slider").first()).toBeVisible();
});

test("basket editor: a basket on one chain has no By chain view", async ({ page }) => {
  await page.goto("/strategies/baskets");
  await page.getByRole("button", { name: t("baskets.card.edit", { name: "Stocks and blue chips" }) }).click();
  const dialog = page.getByRole("dialog", { name: t("baskets.dialog.editTitle") });
  await expect(dialog.getByRole("slider").first()).toBeVisible();
  await expect(dialog.getByRole("radiogroup", { name: t("baskets.byChain.view") })).toHaveCount(0);
});
