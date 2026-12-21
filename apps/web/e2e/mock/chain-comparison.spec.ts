import { expect, test } from "../support/fixtures.ts";
import { basketRow } from "../support/basket.ts";
import { t } from "../support/i18n.ts";

// The chain comparison outside the finder: a basket row, the basket's summary line and the token picker (docs/ASSET_PLACEMENT.md).

test("basket: one line says which chains the money goes to and what limits it; a row opens its comparison and can switch", async ({ page }) => {
  await page.goto("/strategies/baskets");
  await page.getByRole("button", { name: t("baskets.card.edit", { name: "Gold and Visa" }) }).click();
  const dialog = page.getByRole("dialog", { name: t("baskets.dialog.editTitle") });
  const places = dialog.getByTestId("basket-places");
  await expect(places).toContainText("Ethereum 55%");
  await expect(places).toContainText("Solana 30%");
  await expect(places).toContainText("1 token not measured yet");

  await dialog.getByRole("textbox", { name: t("liquidity.batch.label") }).fill("200");
  const row = basketRow(dialog, 1);
  await expect(row).toContainText("Cheapest place");
  await row.getByRole("button", { name: /^Cheapest place/ }).click();
  const comparison = page.getByTestId("chain-comparison");
  await expect(comparison.getByRole("listitem").first()).toContainText(t("compare.current"));
  await comparison.getByRole("button", { name: t("compare.useLabel", { name: "Paxos · Ethereum" }) }).click();
  await expect(comparison).toBeHidden();
  await expect(row).toContainText("PAXG");
});

test("picker: the token searched for says where it is best bought, and its options can be picked from the comparison", async ({ page }) => {
  await page.goto("/strategies/baskets");
  await page.getByRole("button", { name: t("baskets.card.edit", { name: "Blue chips" }) }).click();
  await page
    .getByRole("dialog", { name: t("baskets.dialog.editTitle") })
    .getByRole("button", { name: t("baskets.dialog.addToken") })
    .click();
  const picker = page.getByRole("dialog", { name: t("pickers.dialog.title") });
  await expect(picker.getByRole("option").first()).toBeVisible();
  await expect(picker.getByTestId("picker-places")).toHaveCount(0);

  await picker.getByRole("combobox").fill("XAUt");
  const places = picker.getByTestId("picker-places");
  await expect(places).toContainText("best on Ethereum");
  await places.getByRole("button", { name: t("compare.show") }).click();
  await places.getByRole("button", { name: t("compare.pickLabel", { name: "Paxos · Ethereum" }) }).click();
  await expect(picker.getByRole("list", { name: t("pickers.dialog.picked") })).toContainText("PAXG");
});
