import type { Page } from "@playwright/test";
import { expect, test } from "../support/fixtures.ts";
import { t, tPlural } from "../support/i18n.ts";

// The token catalog's availability filters and its company search. NVIDIA is in the mock catalog from three issuers on BNB Chain
// and one on Ethereum, each in another state of its last availability check; most other tokens were never checked.

const filtersButton = (page: Page) => page.getByRole("button", { name: new RegExp(`^${t("tokens.filters.button")}`) });
const rows = (page: Page) => page.getByRole("row");
/** The name of a row's button that opens a token, by its symbol. */
const opens = (symbol: string) => new RegExp(`^${t("tokens.table.open", { symbol, name: "" }).trim()}`);
const row = (page: Page, symbol: string, chain?: string) => {
  const found = rows(page).filter({ has: page.getByRole("button", { name: opens(symbol) }) });
  return chain ? found.filter({ hasText: chain }) : found;
};
/** The line that counts the tokens listed (not the filter panel's own "Show n tokens" button). */
const count = (page: Page, n: number) => page.getByText(new RegExp(`^${tPlural("tokens.page.count", n)}`));
const state = (key: Parameters<typeof t>[0]) => t(key);

async function openFilters(page: Page) {
  await filtersButton(page).click();
  return page.getByRole("dialog", { name: t("tokens.filters.label") });
}

test("a search for a company groups its tokens by issuer and chain, with each one's last check, and compares them", async ({ page }) => {
  await page.goto("/strategies/tokens");
  await page.getByRole("searchbox", { name: t("tokens.filters.search") }).fill("nvidia");

  const company = page.getByRole("region", { name: t("tokens.company.heading", { query: "nvidia" }) });
  const card = company.locator('[data-company="NVDA"]');
  await expect(card).toContainText("NVIDIA");
  await expect(card).toContainText(tPlural("tokens.company.tokens", 4));

  await test.step("each token says what its last check found, in the catalog's words", async () => {
    await expect(card.getByRole("listitem").filter({ hasText: "xStocks" })).toContainText(state("tokens.availability.state.available_now"));
    // Ondo on BNB Chain could not be routed at $1 and works from $10: the size is named, never a bare "available".
    await expect(card.getByRole("listitem").filter({ hasText: "Ondo" }).filter({ hasText: "BNB" })).toContainText(
      t("tokens.availability.from", { amount: "$10.00" }),
    );
    await expect(card.getByRole("listitem").filter({ hasText: "bStocks" })).toContainText(state("tokens.availability.state.waiting_for_market"));
    // The halted Ondo token on Ethereum is restricted.
    await expect(card.getByRole("listitem").filter({ hasText: "Ondo" }).filter({ hasText: "Ethereum" })).toContainText(
      state("tokens.availability.state.restricted"),
    );
  });

  await test.step("the comparison puts the tokens side by side and never merges them", async () => {
    await card.getByRole("button", { name: t("tokens.company.compare") }).click();
    const dialog = page.getByRole("dialog", { name: t("tokens.company.compareTitle", { name: "NVIDIA" }) });
    await expect(dialog.getByText(t("tokens.company.compareDesc"))).toBeVisible();
    await expect(dialog.getByRole("row")).toHaveCount(5); // the header and four tokens
    await expect(dialog.getByRole("row").filter({ hasText: "bStocks" })).toContainText(state("tokens.availability.state.waiting_for_market"));
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  });
});

test("availability filters read each token's last check; a token never checked is left out and says so", async ({ page }) => {
  await page.goto("/strategies/tokens?class=stock");
  const all = page.getByRole("table");
  // Before any availability filter: assessed and never-assessed tokens alike, the latter saying so.
  await expect(all.getByText(state("tokens.availability.state.not_checked")).filter({ visible: true }).first()).toBeVisible();

  await test.step("available to buy: only what a check found a size to buy and sell back", async () => {
    const panel = await openFilters(page);
    await panel.getByRole("checkbox", { name: t("tokens.filters.availableToBuy") }).click();
    await expect(panel.getByRole("checkbox", { name: t("tokens.filters.availableToBuy") })).toBeChecked();
    await expect(page).toHaveURL(/buy=1/);
    await page.keyboard.press("Escape");
    await expect(count(page, 2)).toBeVisible();
    await expect(row(page, "NVDAx")).toHaveCount(1);
    await expect(row(page, "NVDAon", "BNB")).toHaveCount(1);
    await expect(all.getByText(state("tokens.availability.state.not_checked"))).toHaveCount(0);
    // The chip says what is filtered, and removing it brings the others back.
    await page.getByRole("button", { name: t("tokens.filters.removeChip", { label: t("tokens.filters.availableToBuy") }) }).click();
    await expect(page).not.toHaveURL(/buy=1/);
  });

  await test.step("available for my amount: within the sizes that were checked", async () => {
    const panel = await openFilters(page);
    const amount = panel.getByLabel(t("tokens.filters.amount"));
    await amount.fill("5");
    await amount.press("Enter");
    // $5 is within NVDAx's checked sizes ($1 to $100), but Ondo's only work from $10.
    await expect(count(page, 1)).toBeVisible();
    await expect(row(page, "NVDAx")).toHaveCount(1);
    await amount.fill("50");
    await amount.press("Enter");
    await expect(count(page, 2)).toBeVisible();
    // Above the largest size that was checked, nothing is claimed.
    await amount.fill("5000");
    await amount.press("Enter");
    await expect(page.getByText(t("tokens.page.noMatch"))).toBeVisible();
    await amount.fill("");
    await amount.press("Enter");
    await expect(page).not.toHaveURL(/amount=/);
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
  });

  await test.step("trading status: one state at a time, and 'not checked yet' for the rest", async () => {
    const panel = await openFilters(page);
    const status = panel.getByRole("combobox", { name: t("tokens.filters.tradingStatus") });
    await status.click();
    await page.getByRole("option", { name: state("tokens.availability.state.waiting_for_market") }).click();
    await expect(page).toHaveURL(/status=waiting_for_market/);
    await expect(count(page, 1)).toBeVisible();
    await expect(row(page, "NVDAB")).toHaveCount(1);

    await status.click();
    await page.getByRole("option", { name: state("tokens.availability.state.not_checked") }).click();
    await expect(page).toHaveURL(/status=not_checked/);
    await expect(row(page, "NVDAB")).toHaveCount(0);
    await expect(
      rows(page)
        .filter({ hasText: state("tokens.availability.state.not_checked") })
        .first(),
    ).toBeVisible();
    // Never-checked tokens can't also be available to buy: the two together match nothing.
    await panel.getByRole("checkbox", { name: t("tokens.filters.availableToBuy") }).click();
    await expect(page.getByText(t("tokens.page.noMatch"))).toBeVisible();
  });
});

test("issuer filter keeps one issuer's stocks", async ({ page }) => {
  await page.goto("/strategies/tokens?class=stock");
  const panel = await openFilters(page);
  await panel
    .getByRole("radiogroup", { name: t("tokens.filters.issuer") })
    .getByRole("radio", { name: "bStocks" })
    .click();
  await expect(page).toHaveURL(/issuer=bstocks/);
  await expect(count(page, 1)).toBeVisible();
  await expect(row(page, "NVDAB")).toHaveCount(1);
});
