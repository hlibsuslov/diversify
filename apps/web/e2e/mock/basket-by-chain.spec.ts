import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

// #63, then the basket rail: the editor always says which chains a basket's money goes to: each chain's share and what moving it
// costs, beside the rows. A view only: nothing in it edits a weight or picks a chain (ADR 0002).

test("basket editor: the rail lists the engine's chains with their shares and costs, read-only", async ({ page }) => {
  await page.goto("/strategies/baskets");
  await page.getByRole("button", { name: t("baskets.card.edit", { name: "Gold and Visa" }) }).click();
  const dialog = page.getByRole("dialog", { name: t("baskets.dialog.editTitle") });
  const rail = dialog.getByRole("complementary", { name: t("baskets.editor.summaryLabel") });

  const list = rail.getByTestId("basket-chains");
  const chains = list.getByRole("listitem");
  await expect(chains).toHaveCount(4);
  await expect(chains.nth(0)).toContainText(/Ethereum.*55%/);
  await expect(chains.nth(0)).toContainText(t("baskets.byChain.home"));
  await expect(chains.nth(1)).toContainText(/Solana.*30%/);
  await expect(chains.nth(2)).toContainText(/BNB Chain.*10%/);
  await expect(chains.nth(3)).toContainText(t("baskets.byChain.cash"));
  await expect(chains.nth(3)).toContainText("5%");
  // Each other chain's share is priced on the routes the lane funder runs (Relay), never as a move that happens now.
  await expect(chains.nth(1)).toContainText(/~(< )?\$[\d.]+ \([\d.]+%\) to move/);
  await expect(chains.nth(1)).not.toContainText(t("baskets.byChain.planOnly"));
  const deposit = rail.getByTestId("by-chain-deposit");
  await expect(deposit).toContainText(/\$[\d.]+ stays on Ethereum, \$[\d.]+ goes to other chains\./);
  await expect(deposit).toContainText(t("baskets.byChain.switches"));
  // The bar over the list is the same split, for a screen reader too.
  await expect(rail.getByRole("img", { name: t("baskets.bar.weights", { list: "Ethereum 55%, Solana 30%, BNB Chain 10%, Stablecoins 5%" }) })).toBeVisible();
  // Nothing to edit in the list: no sliders, no weight inputs, no chain picker.
  for (const role of ["slider", "textbox", "combobox", "button"] as const) await expect(list.getByRole(role)).toHaveCount(0);

  // The rows are edited beside it, with no other view to switch to.
  await expect(dialog.getByRole("radiogroup", { name: t("baskets.byChain.view") })).toHaveCount(0);
  await expect(dialog.getByRole("slider").first()).toBeVisible();
  await expect(list).toBeInViewport();
});

test("basket editor: a basket on one chain shows one line", async ({ page }) => {
  await page.goto("/strategies/baskets");
  await page.getByRole("button", { name: t("baskets.card.edit", { name: "Stocks and blue chips" }) }).click();
  const dialog = page.getByRole("dialog", { name: t("baskets.dialog.editTitle") });
  await expect(dialog.getByRole("slider").first()).toBeVisible();
  await expect(dialog.getByRole("radiogroup", { name: t("baskets.byChain.view") })).toHaveCount(0);
  const chains = dialog.getByTestId("basket-chains").getByRole("listitem");
  await expect(chains).toHaveCount(1);
  await expect(chains).toContainText(/Ethereum.*100%/);
  await expect(chains).toContainText(t("baskets.byChain.home"));
  // Nothing moves, so no split is said.
  await expect(dialog.getByTestId("by-chain-deposit")).toHaveCount(0);
});
