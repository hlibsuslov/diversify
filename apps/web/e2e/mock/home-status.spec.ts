import type { Page } from "@playwright/test";
import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

// Home's "Status and numbers": the total bought, the purchases of a period as bars, four figures, and what it says when there is nothing to
// show, when it did not load and when nothing is being bought.

const block = (page: Page) =>
  page
    .getByRole("main")
    .locator("section, div")
    .filter({ has: page.getByRole("heading", { name: t("home.widget.status.name") }) })
    .last();
const chartOf = (page: Page) => block(page).getByRole("img");
const tipOf = (page: Page) => block(page).locator("[data-slot=bar-tooltip]");
const figure = (page: Page, label: "active" | "success" | "fee" | "deposits") =>
  block(page)
    .getByRole("term")
    .filter({ hasText: t(`home.stats.${label}`) })
    .locator("xpath=..");
const dollars = (text: string | null) => Number(/\$([\d,]+(?:\.\d+)?)/.exec(text ?? "")?.[1]?.replaceAll(",", ""));

async function choose(page: Page, period: "7" | "90" | "365" | "all") {
  await block(page)
    .getByRole("combobox", { name: t("home.stats.period") })
    .click();
  await page.getByRole("option", { name: t(`home.stats.periods.${period}`) }).click();
}

test("the total, 30 days of purchases read bar by bar, and four figures", async ({ page }) => {
  await page.goto("/");
  const status = block(page);
  const chart = chartOf(page);
  await expect(status.getByText(t("home.stats.total"), { exact: true })).toBeVisible();
  await expect(status.getByRole("combobox")).toHaveText(t("home.stats.periods.30"));
  await expect(chart.locator("[data-slot=bar]")).toHaveCount(30);
  const total = dollars(
    await status
      .getByText(/^\$\d[\d,]*$/)
      .first()
      .textContent(),
  );

  // The bars add up to what the chart says of the period, and the last one ends on the total.
  await chart.focus();
  await expect(tipOf(page)).toContainText(t("home.stats.tipTotal", { amount: `$${total.toLocaleString("en-US")}` }));
  await page.keyboard.press("Home");
  let sum = 0;
  for (let i = 0; i < 30; i++) {
    const bought = tipOf(page).getByText(/bought$/);
    if (await bought.count()) sum += dollars(await bought.textContent());
    await page.keyboard.press("ArrowRight");
  }
  expect(sum).toBeCloseTo(dollars(await chart.getAttribute("aria-label")), 1);
  await page.keyboard.press("Escape");
  await expect(tipOf(page)).toHaveCount(0);

  await expect(figure(page, "active")).toContainText(/\d of \d/);
  await expect(figure(page, "success")).toContainText(/\d+(\.\d)?%/);
  await expect(figure(page, "fee")).toContainText(/\d+(\.\d)?¢/);
  await expect(figure(page, "deposits")).toContainText(/\$[\d,]+/);
  await expect(status).not.toContainText("NaN");
});

test("another period changes the bars and three figures, never the total or the strategies", async ({ page }) => {
  await page.goto("/");
  const chart = chartOf(page);
  const bars = chart.locator("[data-slot=bar]");
  await expect(bars).toHaveCount(30);
  const total = block(page)
    .getByText(/^\$\d[\d,]*$/)
    .first();
  const [before, active, success] = [await total.textContent(), await figure(page, "active").textContent(), await figure(page, "success").textContent()];

  await choose(page, "7");
  await expect(bars).toHaveCount(7);
  await expect(figure(page, "success")).not.toHaveText(success ?? "");
  await choose(page, "90");
  await expect(bars).toHaveCount(13);
  await choose(page, "all");
  await expect(block(page).getByText(new RegExp(`^${t("home.stats.since", { date: "" })}`))).toBeVisible();
  expect(Math.round(dollars(await chart.getAttribute("aria-label")))).toBe(dollars(before));
  await expect(total).toHaveText(before ?? "");
  await expect(figure(page, "active")).toHaveText(active ?? "");
});

test("the tooltip follows the pointer and stays over the chart at both ends", async ({ page }) => {
  await page.goto("/");
  const chart = chartOf(page);
  await expect(chart).toBeVisible();
  await page.locator("#boot").waitFor({ state: "detached" });
  await chart.scrollIntoViewIfNeeded();
  const plot = (await chart.boundingBox())!;
  const texts = new Set<string>();
  for (const x of [plot.x + 1, plot.x + plot.width / 2, plot.x + plot.width - 1]) {
    await page.mouse.move(x, plot.y + plot.height / 2);
    await expect(chart.locator("[data-slot=bar][data-active]")).toHaveCount(1);
    texts.add((await tipOf(page).textContent()) ?? "");
    const card = (await tipOf(page).boundingBox())!;
    expect(card.x).toBeGreaterThanOrEqual(plot.x - 1);
    expect(card.x + card.width).toBeLessThanOrEqual(plot.x + plot.width + 1);
    expect(card.y).toBeGreaterThan(0);
  }
  expect(texts.size).toBe(3);
  await page.mouse.move(plot.x, plot.y + plot.height + 60);
  await expect(tipOf(page)).toHaveCount(0);
});

test.describe("on a touch screen", () => {
  test.use({ hasTouch: true, viewport: { width: 360, height: 740 } });

  test("a tapped bar stays read until a tap elsewhere, inside the screen even at its top", async ({ page }) => {
    await page.goto("/");
    const chart = chartOf(page);
    // The stopped transfer above the block arrives after it and moves it down: measure once it is there.
    await expect(page.getByTestId("lane-stuck-notice")).toBeVisible();
    await page.locator("#boot").waitFor({ state: "detached" });
    for (const block of ["center", "start"] as const) {
      await chart.evaluate((el, block) => {
        (el as HTMLElement).style.scrollMarginTop = "80px";
        el.scrollIntoView({ block });
      }, block);
      const plot = (await chart.boundingBox())!;
      await page.touchscreen.tap(plot.x + plot.width - 2, plot.y + plot.height / 2);
      await expect(tipOf(page)).toBeVisible();
      const card = (await tipOf(page).boundingBox())!;
      expect(card.x + card.width).toBeLessThanOrEqual(360);
      expect(card.y).toBeGreaterThan(56);
      await figure(page, "active").tap();
      await expect(tipOf(page)).toHaveCount(0);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
  });
});

test("the figures did not load: it says so, the strategies stay, and trying again brings the rest", async ({ page }) => {
  await page.goto("/settings");
  await page.locator("#boot").waitFor({ state: "detached" });
  await page.evaluate(() => {
    const real = window.fetch;
    const w = window as unknown as { analyticsWork: boolean };
    window.fetch = (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      return !w.analyticsWork && url.includes("/analytics") ? Promise.resolve(new Response("{}", { status: 400 })) : real(input, init);
    };
  });
  await page
    .getByRole("link", { name: t("nav.home"), exact: true })
    .first()
    .click();
  const alert = block(page).getByRole("alert");
  await expect(alert).toContainText(t("home.stats.failed"));
  await expect(figure(page, "active")).toContainText(/\d of \d/);
  await expect(figure(page, "deposits")).toContainText("—");
  await page.evaluate(() => Object.assign(window, { analyticsWork: true }));
  await alert.getByRole("button", { name: t("common.tryAgain") }).click();
  await expect(chartOf(page)).toBeVisible();
  await expect(figure(page, "deposits")).toContainText(/\$[\d,]+/);
});

test("green only while strategies really buy: the emergency stop takes it away", async ({ page }) => {
  await page.goto("/");
  await expect(figure(page, "active").locator("[data-slot=status-dot]")).toHaveClass(/bg-success/);
  await page.goto("/?mock=kill");
  await expect(figure(page, "active")).toContainText(t("home.stats.stopped"));
  await expect(figure(page, "active").locator("[data-slot=status-dot]")).toHaveClass(/bg-danger/);
});

test("an account that never bought: one calm line and the next step, no figures", async ({ page }) => {
  await page.goto("/?mock=empty");
  const status = block(page);
  await expect(status.getByText(t("home.summary.nothingBought"), { exact: true })).toBeVisible();
  await expect(status.getByText(t("home.stats.emptyCreate"))).toBeVisible();
  await expect(status.getByRole("link", { name: t("home.brief.newStrategy") })).toHaveAttribute("href", "/strategies?new=1");
  await expect(status.getByRole("combobox")).toHaveCount(0);
  await expect(status.getByRole("term")).toHaveCount(0);
  await expect(status).not.toContainText("NaN");
});

test("the strategies in brief appear in the block only when the Strategies block is not on Home", async ({ page }) => {
  await page.goto("/");
  const status = block(page);
  await expect(chartOf(page)).toBeVisible();
  // Default Home has the Strategies block: the list lives there, not twice.
  await expect(page.getByRole("region", { name: t("nav.strategies") })).toHaveCount(1);
  await expect(status.getByRole("region", { name: t("nav.strategies") })).toHaveCount(0);

  await page.evaluate(() =>
    localStorage.setItem("diversify-home-layout", JSON.stringify({ v: 1, items: [{ id: "status", size: "wide" }], hidden: ["strategies"] })),
  );
  await page.reload();
  const brief = block(page).getByRole("region", { name: t("nav.strategies") });
  await expect(brief).toBeVisible();
  await expect(brief.getByRole("listitem")).toHaveCount(3);
  await expect(brief.getByRole("link", { name: t("home.brief.all") })).toHaveAttribute("href", "/strategies");
});

test("the rest of the holdings can be read and folded back on Home", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto("/");
  const holdings = page.getByRole("region", { name: t("home.pulse.mix") });
  const rows = holdings.getByRole("listitem");
  const toggle = holdings.getByRole("button", { expanded: false });
  await expect(rows).toHaveCount(8);
  await toggle.click();
  await expect(rows).toHaveCount(12);
  await holdings.getByRole("button", { expanded: true }).click();
  await expect(rows).toHaveCount(8);
  await expect(toggle).toBeFocused();
});
