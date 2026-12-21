import { chooseStrategySection } from "../support/app.ts";
import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";
import { untranslatedKeys } from "../support/untranslated.ts";

// Find any error, see which hit the owner's own strategies, open the fix. ?mock=errors holds a real month's failures by their
// measured counts: 37 buys without SOL for the fee, 12 over the premium limit, a few price moves.

test("search finds an entry by its code, a word, or a pasted original text", async ({ page }) => {
  await page.goto("/help/errors?mock=errors");
  const search = page.getByRole("searchbox", { name: t("help.errors.search") });
  const results = page.getByRole("region", { name: t("help.errors.results") });
  for (const query of ["custom program error: 0x1771", "6001", "DVF-BUY-004", 'Simulation failed (swap): {"InstructionError":[3,{"Custom":6001}]}']) {
    await search.fill(query);
    await expect(results.getByRole("listitem").first()).toContainText("DVF-BUY-004");
  }
  await search.fill("6020");
  await expect(results.getByRole("listitem").first()).toContainText("DVF-TX-006");
  await expect(results).toContainText("its cause is not known");
  await search.fill("zzzz");
  await expect(page.getByText(t("help.errors.nothing"))).toBeVisible();

  await search.fill("");
  await page.getByRole("combobox", { name: t("help.errors.family") }).click();
  await page.getByRole("option", { name: t("help.errors.families.fees") }).click();
  await expect(page.locator('[id="DVF-FND-002"]')).toBeVisible();
  await expect(page.locator('[id="DVF-BUY-004"]')).toHaveCount(0);
});

test("the owner's own errors come first, by count, each with one best fix", async ({ page }) => {
  await page.goto("/help/errors?mock=errors");
  const own = page.getByTestId("errors-own");
  const first = own.locator("[data-code]").first();
  await expect(first).toHaveAttribute("data-code", "DVF-FND-002");
  await expect(first).toContainText("×37");
  await expect(first.locator("[data-fix]")).toHaveCount(1);
  await expect(first.locator("[data-fix]")).toHaveAttribute("data-fix", "add_gas");

  // Over the premium limit: patience or another issuer first, a higher limit last, with what it costs.
  const premium = own.locator('[data-code="DVF-BUY-011"]');
  await expect(premium).toContainText("4.05%, limit 2%");
  const fixes = premium.locator("[data-fix]");
  await expect(fixes.last()).toHaveAttribute("data-fix", "raise_premium");
  await premium.getByText("2 other options").click();
  await expect(fixes.last()).toContainText("pay up to 5% above the share price");
  expect(await untranslatedKeys(page)).toEqual([]);
});

test("a suggested limit opens on its field, filled in and unsaved; leaving keeps the old one", async ({ page }) => {
  const writes: string[] = [];
  page.on("request", (r) => {
    if (r.method() !== "GET") writes.push(r.url());
  });
  await page.goto("/strategies?edit=s_mix&set=stockRules.maxPremiumPct&value=5&mock=errors");
  const field = page.locator("#s-stock-premium");
  await expect(field).toHaveValue("5");
  await expect(field).toBeFocused();
  await expect(field).toBeInViewport();
  await expect(page.getByRole("tab", { name: t("strategies.dialog.tabSettings") })).toBeInViewport();
  await expect(page.getByTestId("suggested-setting")).toContainText(t("strategies.suggested.detail"));
  await expect(page.getByRole("button", { name: t("strategies.dialog.saveChanges") })).toBeEnabled();
  await page
    .getByRole("button", { name: t("common.close"), exact: true })
    .last()
    .click();
  await expect(page.locator("#s-stock-premium")).toHaveCount(0);
  expect(writes).toEqual([]);

  // Opened again without the link: the saved limit, and no draft left behind.
  await page.goto("/strategies?edit=s_mix&set=stockRules.maxPremiumPct&mock=errors");
  await expect(page.locator("#s-stock-premium")).toBeVisible();
  await expect(page.locator("#s-stock-premium")).not.toHaveValue("5");
  await expect(page.locator("[data-draft]")).toHaveCount(0);
});

test("a fix chosen in the open strategy goes to its field with the value, and keeps the edits made before", async ({ page }) => {
  await page.goto("/strategies?edit=s_mix&mock=errors");
  const dialog = page.getByRole("dialog");
  const tab = (name: string) => page.getByRole("tab", { name });
  await tab(t("strategies.dialog.tabSettings")).click();
  await chooseStrategySection(dialog, "costs");
  await page.locator("#s-max-fee").fill("3");
  await tab(t("strategies.dialog.tabOverview")).click();

  const premium = page.getByTestId("strategy-health").locator('[data-code="DVF-BUY-011"]');
  await premium.getByText("2 other options").click();
  await premium
    .locator('[data-fix="raise_premium"]')
    .getByRole("link", { name: new RegExp(t("help.errors.openFix")) })
    .click();
  await expect(tab(t("strategies.dialog.tabSettings"))).toHaveAttribute("aria-selected", "true");
  const field = page.locator("#s-stock-premium");
  await expect(field).toBeFocused();
  const notice = page.getByTestId("suggested-setting");
  await expect(field).toHaveValue("5");
  await expect(notice).toContainText("2% → 5%");
  await expect(notice).toBeInViewport();

  // Editing another field keeps the notice; the kept draft has the person's edits, not the suggested value.
  await chooseStrategySection(dialog, "costs");
  await expect(page.locator("#s-max-fee")).toHaveValue("3");
  await page.locator("#s-max-fee").fill("4");
  await expect(notice).toBeInViewport();
  const kept = () => page.evaluate(() => Object.entries(localStorage).find(([k]) => k.includes("draft") && k.includes("s_mix"))?.[1] ?? "{}");
  await expect.poll(async () => JSON.parse(await kept()).values?.maxFeePct).toBe("4");
  expect(JSON.parse(await kept()).values.stockPremium).not.toBe("5");

  // Its own field edited: it is the person's value now.
  await chooseStrategySection(dialog, "timing");
  await field.fill("3");
  await expect(notice).toHaveCount(0);
  await expect.poll(async () => JSON.parse(await kept()).values?.stockPremium).toBe("3");
});

test("a crafted link cannot prefill a loose limit", async ({ page }) => {
  await page.goto("/strategies?edit=s_sol&set=slippageBps&value=5000&mock=errors");
  await expect(page.locator("#s-slippage")).toBeVisible();
  await expect(page.locator("#s-slippage")).not.toHaveValue("50");
  await expect(page.getByTestId("suggested-setting")).toHaveCount(0);
});

test("a strategy shows what keeps going wrong with its best fix, and nothing when all is well", async ({ page }) => {
  await page.goto("/strategies?edit=s_sol&mock=errors");
  const health = page.getByTestId("strategy-health");
  await expect(health.locator("[data-code]").first()).toHaveAttribute("data-code", "DVF-FND-002");
  await expect(health).toContainText("×37");
  await expect(health.getByRole("link", { name: new RegExp(t("help.errors.openFix")) }).first()).toHaveAttribute("href", "/wallets");

  await page.goto("/strategies?edit=s_mix");
  await expect(page.getByRole("region", { name: t("strategies.overview.summary") })).toBeVisible();
  await expect(page.getByTestId("strategy-health")).toHaveCount(0);
});
