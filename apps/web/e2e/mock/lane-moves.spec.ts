import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

// A strategy with lanes says whether money owed between its chains can move, and shows its basket by chain (docs/design/cross-chain-ux.md).
// Reads only: the switches stay in Settings › Cross-chain.

const LANES = "Gold and Visa across chains";
const EVM_SHORT = "0x6F2c…8e47";

test("overview: moves between chains are off by default, and the line leads to the switches; once on, it says so with the limits", async ({ page }) => {
  await page.goto("/strategies");
  await page.getByRole("button", { name: LANES, exact: true }).click();
  const dialog = page.getByRole("dialog", { name: LANES });
  await expect(dialog.getByText(t("strategies.laneMoves.off"), { exact: true })).toBeVisible();

  await dialog.getByRole("link", { name: t("strategies.laneMoves.settings") }).click();
  await expect(page).toHaveURL(/\/settings#cross-chain$/);
  const card = page.getByRole("region", { name: t("settings.crossChain.title") });
  await card.getByRole("switch", { name: t("settings.crossChain.enable") }).click();
  await page
    .getByRole("alertdialog", { name: t("settings.crossChain.confirmTitle") })
    .getByRole("button", { name: t("settings.crossChain.confirmLabel") })
    .click();
  await card.getByRole("switch", { name: t("settings.crossChain.autoLanes") }).click();
  await page
    .getByRole("alertdialog", { name: t("settings.crossChain.autoLanesConfirmTitle") })
    .getByRole("button", { name: t("settings.crossChain.autoLanesConfirmLabel") })
    .click();
  await expect(card.getByRole("switch", { name: t("settings.crossChain.autoLanes") })).toBeChecked();

  await page.goBack();
  await page.getByRole("button", { name: LANES, exact: true }).click();
  // The mock trades on paper: moves are simulated, within the fee limit.
  await expect(page.getByRole("dialog", { name: LANES }).getByText(t("strategies.laneMoves.paper", { fee: "0.5%" }), { exact: true })).toBeVisible();
});

test("overview: the basket by chain, each lane with its share, tokens and wallet", async ({ page }) => {
  await page.goto("/strategies");
  await page.getByRole("button", { name: LANES, exact: true }).click();
  const dialog = page.getByRole("dialog", { name: LANES });
  await dialog.getByText(t("strategies.overview.basketDetails")).click();
  const map = dialog.getByRole("region", { name: t("strategies.laneMap.title"), exact: true });
  const rows = map.getByRole("listitem");
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toContainText("Ethereum");
  await expect(rows.nth(0)).toContainText("60%");
  await expect(rows.nth(0)).toContainText(EVM_SHORT);
  await expect(rows.nth(1)).toContainText("Solana");
  await expect(rows.nth(1)).toContainText("30%");
  await expect(rows.nth(2)).toContainText("10%");
  await expect(rows.nth(2)).toContainText(EVM_SHORT);
});

test("overview: a strategy on one chain has neither line", async ({ page }) => {
  const name = "Weekly rotation from ETH and USDC";
  await page.goto("/strategies");
  await page.getByRole("button", { name, exact: true }).click();
  const dialog = page.getByRole("dialog", { name });
  await expect(dialog.getByRole("heading", { name: t("strategies.overview.nextBuy") })).toBeVisible();
  await expect(dialog.getByTestId("lane-moves")).toHaveCount(0);
  await dialog.getByText(t("strategies.overview.basketDetails")).click();
  await expect(dialog.getByRole("region", { name: t("strategies.laneMap.title"), exact: true })).toHaveCount(0);
});
