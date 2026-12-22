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
    await expect(dialog.getByText(t("compare.legendNoMove", { usd: "$5" }))).toBeVisible();
    await dialog.getByLabel(t("baskets.finder.deposit")).click();
    await page.getByRole("option", { name: /USDT · Ethereum/ }).click();
    await expect(dialog.getByText(t("compare.legend", { usd: "$5" }))).toBeVisible();
  });

  await test.step("gold: Tether's and Paxos' tokens, on Ethereum", async () => {
    await dialog.getByRole("radio", { name: t("baskets.finder.kinds.commodity") }).click();
    await dialog.getByRole("button", { name: /^XAUt/ }).click();
    const result = dialog.getByTestId("placement-result");
    await expect(result.getByText("Tether", { exact: true })).toBeVisible();
    await expect(result.getByText("Paxos", { exact: true })).toBeVisible();
    // One line per issuer, both on Ethereum (the recommendation line above them names the chain too).
    await expect(result.getByRole("listitem").filter({ hasText: "Ethereum" })).toHaveCount(2);
  });
});

test("the finder browses without typing: themes, metals by issuer and by fund, and why a row can't be bought", async ({ page }) => {
  await page.goto("/baskets");
  await page.getByRole("button", { name: t("baskets.finder.trigger") }).click();
  const dialog = page.getByRole("dialog", { name: t("baskets.finder.title") });
  const kind = (k: "etf" | "commodity") => dialog.getByRole("radio", { name: t(`baskets.finder.kinds.${k}`) }).click();
  const theme = (x: "bonds" | "leveraged") => dialog.getByRole("radio", { name: t(`baskets.finder.themes.${x}`) }).click();

  await test.step("funds are listed at once, priced for $5; leveraged ones only under their theme, with why", async () => {
    await kind("etf");
    await expect(dialog.getByRole("button", { name: /S&P 500/ })).toContainText(t("baskets.finder.enough", { usd: "$5" }));
    await expect(dialog.getByRole("button", { name: /TQQQ/ })).toHaveCount(0);
    await theme("bonds");
    await expect(dialog.getByRole("button", { name: /TLT/ })).toBeVisible();
    await expect(dialog.getByRole("button", { name: /S&P 500/ })).toHaveCount(0);
    await theme("leveraged");
    await expect(dialog.getByText(t("baskets.finder.leveragedNote"))).toBeVisible();
    await expect(dialog.getByRole("button", { name: /SQQQ/ })).toContainText(t("baskets.finder.inverse"));
  });

  await test.step("metal tokens apart from fund shares; futures said; an unknown cost is not zero", async () => {
    await kind("commodity");
    const tokens = dialog.getByRole("region", { name: new RegExp(`^${t("baskets.finder.tokens")}`) });
    await expect(tokens.getByRole("button", { name: /^XAUt/ })).toContainText(t("compare.why.network_fee", { usd: "$6" }));
    await expect(dialog.getByRole("button", { name: /Oil \(WTI\)/ })).toContainText(t("baskets.finder.holds.futures"));
    await expect(dialog.getByRole("button", { name: /Precious metals/ })).toContainText(t("baskets.finder.costUnknown"));
  });

  await test.step("under the venue's minimum the row says from what", async () => {
    await dialog.getByLabel(t("baskets.finder.browseBuy")).fill("0.5");
    await expect(dialog.getByRole("button", { name: /^Silver/ })).toContainText(t("baskets.finder.minBuy", { usd: "$1" }));
  });

  await test.step("search crosses kinds", async () => {
    await dialog.getByLabel(t("baskets.finder.searchLabel")).fill("silver");
    await expect(dialog.getByRole("button", { name: /^Silver/ })).toContainText(t("baskets.finder.kindOne.commodity"));
  });
});

test("coins and a search that didn't answer say so, never that nothing was found", async ({ page }) => {
  await page.goto("/baskets?mock=lists-error,catalog-error");
  await page.getByRole("button", { name: t("baskets.finder.trigger") }).click();
  const dialog = page.getByRole("dialog", { name: t("baskets.finder.title") });
  await dialog.getByRole("radio", { name: t("baskets.finder.kinds.crypto") }).click();
  await expect(dialog.getByRole("alert")).toContainText(t("common.couldNotLoad"));
  await dialog.getByRole("textbox", { name: t("baskets.finder.searchLabel") }).fill("NVDA");
  await expect(dialog.getByRole("alert")).toContainText(t("common.couldNotLoad"));
  await expect(dialog.getByText(t("baskets.finder.none"))).toHaveCount(0);
});

test("the finder says when it can't read the catalog, and offers to try again", async ({ page }) => {
  await page.goto("/baskets?mock=catalog-error");
  await page.getByRole("button", { name: t("baskets.finder.trigger") }).click();
  const dialog = page.getByRole("dialog", { name: t("baskets.finder.title") });
  await dialog.getByRole("radio", { name: t("baskets.finder.kinds.etf") }).click();
  await expect(dialog.getByRole("alert")).toContainText(t("common.couldNotLoad"));
  await expect(dialog.getByRole("button", { name: t("common.tryAgain") })).toBeVisible();
});
