import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

// #28: a tokenized stock's details link to its issuer's own page, so the owner can read the terms before buying.

const opens = (symbol: string) => new RegExp(`^${t("tokens.table.open", { symbol, name: "" }).trim()}`);

for (const [symbol, issuer, href] of [
  ["NVDAx", "xStocks", "https://xstocks.fi"],
  ["NVDAon", "Ondo", "https://ondo.finance/global-markets"],
  ["NVDAB", "bStocks", "https://www.binance.com/en/support/announcement/detail/2c0c92ed15ac42d1b14bb1eac00d22bb"],
] as const) {
  test(`a ${issuer} stock links to its issuer`, async ({ page }) => {
    await page.goto("/strategies/tokens");
    await page.getByRole("searchbox", { name: t("tokens.filters.search") }).fill("nvidia");
    await page
      .getByRole("button", { name: opens(symbol) })
      .first()
      .click();
    const link = page.getByRole("dialog").getByRole("link", { name: t("tokens.dialog.issuerLink", { issuer }) });
    await expect(link).toHaveAttribute("href", href);
    await expect(link).toHaveAttribute("target", "_blank");
  });
}
