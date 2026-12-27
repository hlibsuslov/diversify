import type { Locator, Page } from "@playwright/test";
import { basketRow, openRow, weightOf } from "../support/basket.ts";
import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

// Liquidity at a glance: a chip on every token of the asset finder and the basket editor, measured by looking (no button), and a
// table behind it. The mock keeps ladders for gold and a few crypto tokens: XAUt deep to $10K, PAXG comfortable to $100, LINK and UNI
// deep, AAVE measured three days ago, PEPE thin; TSLAx on Ethereum was never measured.

/** The chip of a measured token: a button named by its whole label. */
const chip = (scope: Locator | Page, label: string): Locator => scope.getByRole("button", { name: t("liquidity.aria", { label }), exact: true });
/** The chip of a token with nothing to open (not measured, being measured): an image named by its label. */
const plainChip = (scope: Locator | Page, label: string): Locator => scope.getByRole("img", { name: t("liquidity.aria", { label }), exact: true });
/** The table a chip opens. */
const table = (page: Page, label: string): Locator => page.getByRole("dialog", { name: t("liquidity.aria", { label }), exact: true });

/** The finder open on gold. */
async function openGold(page: Page): Promise<Locator> {
  await page.goto("/strategies/baskets");
  await page.getByRole("button", { name: t("baskets.finder.trigger") }).click();
  const dialog = page.getByRole("dialog", { name: t("baskets.finder.title") });
  await dialog
    .getByRole("navigation")
    .getByRole("button", { name: t("baskets.finder.kinds.commodity") })
    .click();
  await dialog.getByRole("button", { name: /^XAUt/ }).click();
  await expect(dialog.getByTestId("placement-result")).toBeVisible();
  return dialog;
}

test("asset finder: every option carries its liquidity, measured by looking, with its table on hover, focus and click", async ({ page }) => {
  const dialog = await openGold(page);
  const result = dialog.getByTestId("placement-result");
  const deep = chip(result, "Deep · up to $10K+");

  await test.step("one chip per option, at the chosen buy size; nothing to press to measure", async () => {
    await expect(deep).toBeVisible();
    await expect(chip(result, "OK · up to $100")).toBeVisible();
    await expect(result.getByText("Needs a check")).toHaveCount(0);
    await expect(result.getByRole("button", { name: /check|measure/i })).toHaveCount(0);
  });

  await test.step("hovering shows the cost at each size, how far it was tested, and pools and volume as context", async () => {
    // Choosing gold left the pointer where the chip then appeared: a hover starts from outside it.
    await page.mouse.move(0, 0);
    await deep.hover();
    const popover = table(page, "Deep · up to $10K+");
    await expect(popover).toBeVisible();
    const rows = popover.getByRole("row");
    await expect(rows).toHaveCount(4);
    await expect(rows.nth(0)).toContainText("$10");
    await expect(rows.nth(0)).toContainText("0.06%");
    await expect(rows.nth(3)).toContainText("$10K");
    await expect(popover).toContainText(t("liquidity.tested", { usd: "$10K" }));
    await expect(popover).toContainText(t("liquidity.context"));
    await expect(popover).toContainText(t("liquidity.pools"));
    // Looking never takes focus from what is being typed in.
    await expect(popover).not.toBeFocused();
    await page.mouse.move(2, 2);
    await expect(popover).toBeHidden();
  });

  await test.step("a click keeps the table open; Escape closes the table and leaves the finder", async () => {
    await deep.click();
    const popover = table(page, "Deep · up to $10K+");
    await expect(popover).toBeVisible();
    await page.mouse.move(2, 2);
    await expect(popover).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(popover).toBeHidden();
    await expect(dialog).toBeVisible();
  });

  await test.step("the keyboard shows it on focus, Enter pins it, Escape closes it for good", async () => {
    const popover = table(page, "Deep · up to $10K+");
    await deep.focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    await expect(deep).toBeFocused();
    await expect(popover).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(popover).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(popover).toBeHidden();
    await expect(deep).toBeFocused();
    // Focus coming back to the chip does not open the table again.
    await page.waitForTimeout(300);
    await expect(popover).toBeHidden();
    await expect(dialog).toBeVisible();
  });
});

test("asset finder: a token being measured reads Measuring… and fills in by itself; looking stops when none waits", async ({ page }) => {
  // The next look comes 30 s after the first.
  test.setTimeout(70_000);
  // With no baskets the page asks for no liquidity of its own, so the first answer below is the finder's.
  await page.goto("/strategies/baskets?mock=baskets-0");
  // The mock installs itself while the app starts: wait for a page it has answered before standing in front of it.
  await expect(page.getByRole("button", { name: t("baskets.finder.trigger") })).toBeVisible();
  // The mock never queues. Stand in for the server: the first answer says every unmeasured token waits, the next ones don't.
  await page.evaluate(() => {
    const real = window.fetch.bind(window);
    let calls = 0;
    const checks: boolean[] = [];
    Object.defineProperty(window, "liquidityCalls", { get: () => calls });
    Object.defineProperty(window, "liquidityChecks", { get: () => checks });
    window.fetch = async (input, init) => {
      const res = await real(input, init);
      if (!String(input instanceof Request ? input.url : input).endsWith("/api/liquidity")) return res;
      calls++;
      checks.push(JSON.parse(String(init?.body ?? "{}")).check);
      const answer = await res.json();
      if (calls === 1) for (const p of answer.profiles) p.queued = p.steps.length === 0;
      return new Response(JSON.stringify(answer), { status: res.status, headers: { "Content-Type": "application/json" } });
    };
  });
  await page.getByRole("button", { name: t("baskets.finder.trigger") }).click();
  const dialog = page.getByRole("dialog", { name: t("baskets.finder.title") });
  await dialog.getByLabel(t("baskets.finder.searchLabel")).fill("TSLA");
  await dialog.getByRole("button", { name: /^TSLA/ }).first().click();
  const result = dialog.getByTestId("placement-result");

  await expect(plainChip(result, "Measuring…")).toBeVisible();
  await expect(result.getByText("Needs a check")).toHaveCount(0);
  await expect(result.getByText("Not assessed yet")).toHaveCount(0);
  // The same stock on the other network, already measured: no fill.
  await expect(chip(result, "Not buyable")).toBeVisible();

  // One look every 30 s, and none asks to measure: the placement queued the options that can still be bought, and only those.
  await expect(plainChip(result, "Not measured · pools $3.2M, not a quote")).toBeVisible({ timeout: 40_000 });
  await expect(plainChip(result, "Measuring…")).toHaveCount(0);
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => (window as unknown as { liquidityCalls: number }).liquidityCalls)).toBe(2);
  expect(await page.evaluate(() => (window as unknown as { liquidityChecks: boolean[] }).liquidityChecks)).toEqual([false, false]);
});

/** A basket row's One buy cell: the row's one line about a buy. */
const cell = (dialog: Locator, n: number): Locator => basketRow(dialog, n).getByTestId("row-status");
/** The cells that warn: what the owner should look at. */
const warnings = (dialog: Locator): Locator => dialog.locator("[data-testid=row-status][data-tone=warning], [data-testid=row-status][data-tone=danger]");

test("a token measured again keeps its last profile, with its age; Measuring… only where nothing was measured", async ({ page }) => {
  await page.goto("/strategies/baskets?mock=measuring");
  await page.getByRole("button", { name: t("baskets.card.edit", { name: "Blue chips" }) }).click();
  const dialog = page.getByRole("dialog", { name: t("baskets.dialog.editTitle") });
  const batch = dialog.getByRole("textbox", { name: t("liquidity.batch.label") });
  // A batch whose buys carry Ethereum's network fee: the cell then says the grade.
  await batch.fill("100");
  await expect(cell(dialog, 1)).toHaveText("Deep · 0.07%");
  await expect(cell(dialog, 3)).toHaveText("Outdated · 3d");
  await expect(dialog.getByText(t("liquidity.measuring"))).toHaveCount(0);
  // The advice still reads the last profile while it is measured again: short on the line, whole in the details.
  await batch.fill("5000");
  await expect(cell(dialog, 2)).toHaveText(t("baskets.editor.costlyAt", { buy: "$1.5K" }));
  await expect((await openRow(dialog, "UNI")).getByText(t("liquidity.advice.aboveComfortable", { buy: "$1.5K", bound: "$1K" }))).toBeVisible();
});

test("basket editor: a grade on every token row, and at most one advice line at the typical batch", async ({ page }) => {
  await page.goto("/strategies/baskets");
  await page.getByRole("button", { name: t("baskets.card.edit", { name: "Blue chips" }) }).click();
  const dialog = page.getByRole("dialog", { name: t("baskets.dialog.editTitle") });
  const batch = dialog.getByRole("textbox", { name: t("liquidity.batch.label") });

  await test.step("a batch starts from the strategies' own", async () => {
    await expect(batch).toHaveValue(/^\d+(\.\d+)?$/);
  });

  await test.step("every token row has its grade and this buy's cost; an old measurement says so and claims nothing; no advice while every buy is comfortable", async () => {
    await batch.fill("100");
    await expect(cell(dialog, 1)).toHaveText("Deep · 0.07%");
    await expect(cell(dialog, 1)).toHaveAccessibleName(
      t("baskets.editor.statusName", { name: "LINK", status: t("baskets.editor.costsName", { grade: "Deep", pct: "0.07%" }) }),
    );
    await expect(cell(dialog, 2)).toHaveText("Deep · 0.20%");
    await expect(cell(dialog, 3)).toHaveText("Outdated · 3d");
    await expect(warnings(dialog)).toHaveCount(0);
  });

  await test.step("a big batch puts one line on the row that can't take its share comfortably, and moves no weight", async () => {
    await batch.fill("5000");
    await expect(warnings(dialog)).toHaveCount(1);
    await expect(cell(dialog, 2)).toHaveText(t("baskets.editor.costlyAt", { buy: "$1.5K" }));
    for (const [n, value] of [
      [1, "40"],
      [2, "30"],
      [3, "30"],
    ] as const)
      await expect(weightOf(dialog, n)).toHaveValue(value);
    await batch.fill("100");
    await expect(warnings(dialog)).toHaveCount(0);
  });

  await test.step("the table of a row opens from the keyboard and Escape closes only the table", async () => {
    await dialog.getByRole("button", { name: t("baskets.editor.details", { name: "UNI" }), exact: true }).focus();
    await page.keyboard.press("Enter");
    const details = dialog.getByRole("region", { name: t("baskets.editor.details", { name: "UNI" }), exact: true });
    const ladder = details.getByRole("table", { name: t("liquidity.cost") });
    await expect(ladder.getByRole("row")).toHaveCount(4);
    await expect(ladder.getByRole("row").filter({ hasText: "$1K" })).toContainText("0.40%");
    await expect(details.getByText(t("baskets.editor.thisBuy", { usd: "$30", pct: "0.20%" }))).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(details).toBeHidden();
    await expect(dialog).toBeVisible();
  });
});

test("a token never measured, waiting in the queue, says where it stands", async ({ page }) => {
  await page.goto("/strategies/baskets?mock=measuring");
  await page.getByRole("button", { name: t("baskets.card.edit", { name: "Memes" }) }).click();
  const dialog = page.getByRole("dialog", { name: t("baskets.dialog.editTitle") });
  await dialog.getByRole("textbox", { name: t("liquidity.batch.label") }).fill("1000");
  await expect(cell(dialog, 2)).toHaveText("Measuring… · #2 in queue");
});

test("basket editor: a token that can't take its share says so, and the line follows the buy size", async ({ page }) => {
  await page.goto("/strategies/baskets");
  await page.getByRole("button", { name: t("baskets.card.edit", { name: "Memes" }) }).click();
  const dialog = page.getByRole("dialog", { name: t("baskets.dialog.editTitle") });
  const batch = dialog.getByRole("textbox", { name: t("liquidity.batch.label") });

  // PEPE is measured thin: a $60 buy fills, dearly. SHIB was never measured: its pools are context, not a grade.
  await batch.fill("100");
  await expect(cell(dialog, 1)).toHaveText(t("baskets.editor.costlyAt", { buy: "$60" }));
  await expect(cell(dialog, 2)).toHaveText("Not measured · pools $18.3M, not a quote");

  // $600 lies between $100, which fits, and $1,000, which doesn't: nothing is claimed until it is measured at its own size.
  await batch.fill("1000");
  await expect(cell(dialog, 1)).toHaveText("Not measured at $600");
  await expect(warnings(dialog)).toHaveCount(0);

  await batch.fill("2000");
  await expect(cell(dialog, 1)).toHaveText(t("compare.why.costly", { pct: "2.20%" }));
  await expect((await openRow(dialog, "PEPE")).getByText(t("liquidity.advice.aboveLimit", { buy: "$1.2K" }))).toBeVisible();
  // Nothing is said about a token that was never measured, and the weights stay as they were.
  await expect(warnings(dialog)).toHaveCount(1);
  await expect(weightOf(dialog, 1)).toHaveValue("60");
  await expect(weightOf(dialog, 2)).toHaveValue("40");
});
