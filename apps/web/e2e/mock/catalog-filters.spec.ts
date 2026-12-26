import type { Page } from "@playwright/test";
import { expect, test } from "../support/fixtures.ts";
import { t, tPlural } from "../support/i18n.ts";

// The token catalog's availability filters and its company search. NVIDIA is in the mock catalog from three issuers on BNB Chain
// and one on Ethereum, each in another state of its last availability check; most other tokens were never checked.

const filtersButton = (page: Page) => page.getByRole("button", { name: new RegExp(`^${t("filterBar.button")}`) });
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
/** Every plural form of a message, whatever number it holds. */
const anyCount = (key: Parameters<typeof t>[0]) =>
  new RegExp(
    `^(${t(key)
      .split("|")
      .map((form) =>
        form
          .trim()
          .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
          .replace("\\{count\\}", "[\\d,]+"),
      )
      .join("|")})$`,
  );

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
  // Before any availability filter: assessed and never-assessed tokens alike, the latter offering the check.
  await expect(all.getByText(t("tokens.availability.checkNow"), { exact: true }).filter({ visible: true }).first()).toBeVisible();

  await test.step("available to buy: only what a check found a size to buy and sell back", async () => {
    const panel = await openFilters(page);
    await panel.getByRole("checkbox", { name: t("tokens.filters.availableToBuy") }).click();
    await expect(panel.getByRole("checkbox", { name: t("tokens.filters.availableToBuy") })).toBeChecked();
    await expect(page).toHaveURL(/buy=1/);
    await page.keyboard.press("Escape");
    await expect(count(page, 3)).toBeVisible();
    await expect(row(page, "NVDAx")).toHaveCount(1);
    await expect(row(page, "NVDAon", "BNB")).toHaveCount(1);
    // Vx: a thin pool, but a market maker fills it.
    await expect(row(page, "Vx")).toHaveCount(1);
    await expect(all.getByText(t("tokens.availability.checkNow"), { exact: true })).toHaveCount(0);
    // The chip says what is filtered, and removing it brings the others back.
    await page.getByRole("button", { name: t("filterBar.remove", { label: t("tokens.filters.availableToBuy") }) }).click();
    await expect(page).not.toHaveURL(/buy=1/);
  });

  await test.step("available for my amount: within the sizes that were checked", async () => {
    const panel = await openFilters(page);
    const amount = panel.getByLabel(t("tokens.filters.amount"));
    await amount.fill("5");
    await amount.press("Enter");
    // $5 is within NVDAx's and Vx's checked sizes ($1 to $100), but Ondo's only work from $10.
    await expect(count(page, 2)).toBeVisible();
    await expect(row(page, "NVDAx")).toHaveCount(1);
    await amount.fill("50");
    await amount.press("Enter");
    await expect(count(page, 3)).toBeVisible();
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
    // The states are a row of choices inside the panel: no second list opens over it.
    const status = panel.getByRole("radiogroup", { name: t("tokens.filters.tradingStatus") });
    await status.getByRole("radio", { name: state("tokens.availability.state.waiting_for_market") }).click();
    await expect(page).toHaveURL(/status=waiting_for_market/);
    await expect(count(page, 1)).toBeVisible();
    await expect(row(page, "NVDAB")).toHaveCount(1);

    await status.getByRole("radio", { name: state("tokens.availability.state.not_checked") }).click();
    await expect(page).toHaveURL(/status=not_checked/);
    await expect(row(page, "NVDAB")).toHaveCount(0);
    await expect(
      rows(page)
        .filter({ hasText: t("tokens.availability.checkNow") })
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

/** The line that counts the tokens agrees with what is listed: every row when they fit on a page, else the pager's total. */
async function expectCountMatchesRows(page: Page) {
  await expect(rows(page).nth(1)).toBeVisible();
  await expect(page.getByText(t("tokens.page.updating").trim())).toHaveCount(0);
  const line = await page.getByText(anyCount("tokens.page.count")).first().textContent();
  const total = Number((line ?? "").replace(/[^\d]/g, ""));
  const listed = (await rows(page).count()) - 1; // the header row
  expect(listed).toBe(Math.min(total, 50));
  if (total > 50) await expect(page.getByText(t("common.pageRange", { from: "1", to: "50", total: total.toLocaleString("en-US") }))).toBeVisible();
}

test("a minimum includes the amount itself, compares the exact figure and says it in the chip", async ({ page }) => {
  // MOONPUP has $31,000 of liquidity exactly: an old link's minimum at that figure keeps it, a cent above leaves it out.
  await page.goto("/strategies/tokens?q=moonpup&minLiq=31000");
  await expect(row(page, "MOONPUP")).toHaveCount(1);
  await expect(
    page.getByRole("button", { name: t("filterBar.remove", { label: t("tokens.filters.liquidityAtLeast", { amount: "$31,000.00" }) }) }),
  ).toBeVisible();
  await expectCountMatchesRows(page);

  await page.goto("/strategies/tokens?q=moonpup&minLiq=31000.01");
  await expect(
    page.getByRole("button", { name: t("filterBar.remove", { label: t("tokens.filters.liquidityAtLeast", { amount: "$31,000.01" }) }) }),
  ).toBeVisible();
  // Nothing left: the empty state names the search and offers a way out of each.
  await expect(page.getByText(t("tokens.page.noMatch"))).toBeVisible();
  await expect(page.getByText(t("tokens.page.noMatchSearch", { query: "moonpup" }))).toBeVisible();
  await page.getByRole("button", { name: t("tokens.page.clearSearch") }).click();
  await expect(page).not.toHaveURL(/[?&]q=/);
  await expect(page).toHaveURL(/minLiq=31000.01/);

  await test.step("the panel's steps are short labels with the full amount on hover, and the count follows", async () => {
    await page.goto("/strategies/tokens");
    const panel = await openFilters(page);
    const liquidity = panel.getByRole("radiogroup", { name: t("tokens.filters.minLiquidity") });
    const step = liquidity.getByRole("radio", { name: t("tokens.filters.atLeast", { amount: "$10K" }) });
    await expect(step).toHaveAttribute("title", t("tokens.filters.atLeastFull", { amount: "$10,000" }));
    await step.click();
    await expect(page).toHaveURL(/minLiq=10000/);
    await expect(step).toHaveAttribute("aria-checked", "true");
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
    // Still in force after the panel closed: the chip names it.
    await expect(page.getByRole("button", { name: t("filterBar.remove", { label: t("tokens.filters.liquidityAtLeast", { amount: "$10K" }) }) })).toBeVisible();
    await expectCountMatchesRows(page);
  });
});

test("favorites, undo and reset: the panel applies at once, undo puts back what was there, and the sort is never touched", async ({ page }) => {
  await page.goto("/strategies/tokens?sort=symbol&chain=bsc");
  let panel = await openFilters(page);

  await test.step("undo changes returns to the conditions the panel opened with", async () => {
    const undo = panel.getByRole("button", { name: t("tokens.filters.undo") });
    await expect(undo).toBeDisabled();
    await panel.getByRole("checkbox", { name: t("tokens.filters.favoritesOnly") }).click();
    await expect(page).toHaveURL(/favorite=1/);
    await expect(undo).toBeEnabled();
    await undo.click();
    await expect(page).not.toHaveURL(/favorite=1/);
    await expect(page).toHaveURL(/chain=bsc/);
    await expect(page).toHaveURL(/sort=symbol/);
  });

  await test.step("favorites only: the count is what is listed", async () => {
    await panel.getByRole("checkbox", { name: t("tokens.filters.favoritesOnly") }).click();
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
    await expectCountMatchesRows(page);
  });

  await test.step("a group clears on its own; Reset clears the panel and leaves the search and the sort", async () => {
    panel = await openFilters(page);
    await panel.getByRole("button", { name: t("filterBar.clearGroup", { group: t("tokens.filters.groupAsset") }) }).click();
    await expect(page).not.toHaveURL(/chain=/);
    await expect(page).toHaveURL(/favorite=1/);
    await panel.getByRole("button", { name: t("filterBar.reset") }).click();
    await expect(page).not.toHaveURL(/favorite=1/);
    await expect(page).toHaveURL(/sort=symbol/);
    await page.keyboard.press("Escape");
  });

  await test.step("clearing every filter from the chips keeps the sort too", async () => {
    await page.goto("/strategies/tokens?sort=symbol&chain=bsc&favorite=1");
    await page.getByRole("button", { name: tPlural("tokens.filters.clear", 2) }).click();
    await expect(page).toHaveURL(/sort=symbol/);
    await expect(page).not.toHaveURL(/chain=|favorite=/);
  });
});

test("tags are chosen inside the panel, without a second list over it", async ({ page }) => {
  await page.goto("/strategies/tokens");
  const panel = await openFilters(page);
  const tags = panel.getByRole("radiogroup", { name: t("tokens.filters.tag") });
  await tags.getByRole("radio", { name: "meme", exact: true }).click();
  await expect(page).toHaveURL(/tag=meme/);
  await expect(page.getByRole("listbox")).toHaveCount(0);
  // Escape closes the panel and only the panel.
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expect(page.getByRole("button", { name: t("filterBar.remove", { label: `${t("tokens.filters.tag")}: meme` }) })).toBeVisible();
  await expectCountMatchesRows(page);
});

test("on a 360 px phone the panel is a dialog whose last option, Reset and the results button are all reachable", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await page.goto("/strategies/tokens");
  const panel = await openFilters(page);
  const last = panel.getByRole("radio", { name: state("tokens.availability.state.not_checked") });
  await last.scrollIntoViewIfNeeded();
  await last.click();
  await expect(page).toHaveURL(/status=not_checked/);
  const show = panel.getByRole("button", { name: anyCount("tokens.filters.show") });
  for (const control of [panel.getByRole("button", { name: t("filterBar.reset") }), show, last]) {
    await expect(control).toBeInViewport();
  }
  const [box, viewport] = [await panel.boundingBox(), page.viewportSize()];
  expect(box && viewport && box.x >= 0 && box.x + box.width <= viewport.width).toBeTruthy();
  await show.click();
  await expect(panel).toBeHidden();
  await expect(
    page.getByRole("button", {
      name: t("filterBar.remove", { label: `${t("tokens.filters.tradingStatus")}: ${state("tokens.availability.state.not_checked")}` }),
    }),
  ).toBeVisible();
});

test("on a slow device a tick right after Undo changes still turns the filter on", async ({ page }) => {
  // The address bar changes before the panel redraws; a tick must flip what is set, not what was drawn.
  const cdp = await page.context().newCDPSession(page);
  await page.goto("/strategies/tokens?sort=symbol&chain=bsc");
  const panel = await openFilters(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 8 });
  const favorites = panel.getByRole("checkbox", { name: t("tokens.filters.favoritesOnly") });
  await favorites.click();
  await expect(page).toHaveURL(/favorite=1/);
  await panel.getByRole("button", { name: t("tokens.filters.undo") }).click();
  await expect(page).not.toHaveURL(/favorite=1/);
  await favorites.click();
  await expect(page).toHaveURL(/favorite=1/);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
});

test("on a slow device a chip removed just before the panel opens leaves focus in the panel", async ({ page }) => {
  // The list behind redraws late: handing focus to the next chip then would pull it out of the panel, which closes it.
  const cdp = await page.context().newCDPSession(page);
  await page.goto("/strategies/tokens?class=stock&buy=1");
  await expect(row(page, "NVDAx")).toHaveCount(1);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 6 });
  const chip = page.getByRole("button", { name: t("filterBar.remove", { label: t("tokens.filters.availableToBuy") }) });
  await chip.click();
  const panel = await openFilters(page);
  const amount = panel.getByLabel(t("tokens.filters.amount"));
  await amount.fill("5");
  await expect(chip).toHaveCount(0);
  await expect(amount).toBeFocused();
  await expect(panel).toBeVisible();
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
});
