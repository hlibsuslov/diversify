import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

test("asset finder: kind, then asset; the engine names the issuer and chain, and gold is the issuer's token only", async ({ page }) => {
  await page.goto("/strategies/baskets");
  await page.getByRole("button", { name: t("baskets.finder.trigger") }).click();
  const dialog = page.getByRole("dialog", { name: t("baskets.finder.title") });

  await test.step("a stock: every issuer, one recommended", async () => {
    await dialog.getByLabel(t("baskets.finder.searchLabel")).fill("NVDA");
    await dialog.getByRole("button", { name: /^NVDA/ }).first().click();
    const result = dialog.getByTestId("placement-result");
    await expect(result.getByText(t("compare.best"), { exact: true })).toHaveCount(1);
    await expect(result.getByText("Ondo", { exact: true }).first()).toBeVisible();
    await expect(result.getByText("xStocks", { exact: true }).first()).toBeVisible();
  });

  await test.step("crypto: suggestions from the ranked search (a name finds its symbol), placed from the chosen token", async () => {
    await dialog.getByRole("radio", { name: t("baskets.finder.kinds.crypto") }).click();
    await dialog.getByLabel(t("baskets.finder.searchLabel")).fill("chainlink");
    const first = dialog.getByRole("listitem").first().getByRole("button");
    await expect(first).toHaveAccessibleName(/^LINK/);
    await first.click();
    await expect(dialog.getByTestId("placement-result").getByText("LINK").first()).toBeVisible();
  });

  await test.step("the comparison says why each other option isn't it, and what the cost counts", async () => {
    await dialog.getByRole("radio", { name: t("baskets.finder.kinds.stock") }).click();
    await dialog.getByLabel(t("baskets.finder.searchLabel")).fill("NVDA");
    await dialog.getByRole("button", { name: /^NVDA/ }).first().click();
    const lines = dialog.getByTestId("chain-comparison").getByRole("listitem");
    await expect(lines.first()).toContainText(t("compare.best"));
    await expect(lines.filter({ hasText: "Ethereum" })).toContainText(t("compare.why.halted"));
    await expect(lines.filter({ hasText: "KyberSwap" })).toHaveCount(1);
    await expect(dialog.getByText(t("compare.legendNoMove", { usd: "$10" }))).toBeVisible();
    await dialog.getByLabel(t("baskets.finder.deposit")).click();
    await page.getByRole("option", { name: /USDT · Ethereum/ }).click();
    await expect(dialog.getByText(t("compare.legend", { usd: "$10" }))).toBeVisible();
  });

  await test.step("gold: Tether's and Paxos' tokens, on Ethereum", async () => {
    await dialog.getByRole("radio", { name: t("baskets.finder.kinds.commodity") }).click();
    await dialog.getByRole("button", { name: /^XAU/ }).click();
    const result = dialog.getByTestId("placement-result");
    await expect(result.getByText("Tether", { exact: true })).toBeVisible();
    await expect(result.getByText("Paxos", { exact: true })).toBeVisible();
    // One line per issuer, both on Ethereum (the recommendation line above them names the chain too).
    await expect(result.getByRole("listitem").filter({ hasText: "Ethereum" })).toHaveCount(2);
  });
});
