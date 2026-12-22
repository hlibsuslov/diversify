import type { Page } from "@playwright/test";
import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

// Home's "Status and numbers": the total bought with its 30-day line, four quiet figures, the empty account, and the
// strategies in brief when the Strategies block is not on Home.

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const block = (page: Page) =>
  page
    .getByRole("main")
    .locator("section, div")
    .filter({ has: page.getByRole("heading", { name: t("home.widget.status.name") }) })
    .last();
const chartName = new RegExp(`^${esc(t("home.stats.chart", { from: "§", to: "§" }).split("§")[0] ?? "")}`);

test("the total bought leads, its last 30 days read point by point, then four figures", async ({ page }) => {
  await page.goto("/");
  const status = block(page);
  await expect(status.getByText(t("home.stats.total"), { exact: true })).toBeVisible();
  await expect(status.getByText(/^\$\d[\d,]*$/).first()).toBeVisible();
  await expect(status.getByText(new RegExp(esc(t("home.stats.recent", { amount: "§" })).replace("§", ".+")))).toBeVisible();

  // The chart: no axes, a summary for screen readers, and the arrow keys move a tooltip from day to day.
  const chart = status.getByRole("img", { name: chartName });
  await expect(chart).toBeVisible();
  await chart.focus();
  const tip = status.getByText(new RegExp(`^${esc(t("home.stats.tipTotal", { amount: "§" })).replace("§", "\\$[\\d,]+")}$`));
  await expect(tip).toBeVisible();
  await page.keyboard.press("Home");
  await expect(tip).toBeVisible();
  await chart.blur();
  await expect(tip).toHaveCount(0);

  const figures = status.getByRole("definition").locator("xpath=ancestor::dl");
  await expect(figures.first()).toBeVisible();
  for (const label of ["home.stats.success", "home.stats.fee", "home.stats.active", "home.stats.deposits"] as const)
    await expect(status.getByRole("term").filter({ hasText: t(label) })).toBeVisible();
  // A fee per buy under a dollar is written in cents.
  await expect(status.getByText(/^\d+(\.\d)?¢$|^< 0\.1¢$/)).toBeVisible();
  await expect(status).not.toContainText("NaN");
});

test("the chart marker tracks fast pointer moves and the tooltip updates by day", async ({ page }) => {
  await page.goto("/");
  const chart = block(page).getByRole("img", { name: chartName });
  await chart.scrollIntoViewIfNeeded();
  await page.locator("#boot").waitFor({ state: "detached" });
  const plot = (await chart.boundingBox())!;
  const marker = chart.locator("[data-slot=trend-marker]");
  const tip = chart.locator("[data-slot=trend-tooltip]");
  async function moveTo(fraction: number) {
    const x = plot.x + plot.width * fraction;
    await page.mouse.move(x, plot.y + plot.height / 2);
    await expect(tip).toBeVisible();
    const point = (await marker.boundingBox())!;
    expect(Math.abs(point.x + point.width / 2 - x)).toBeLessThanOrEqual(1);
  }

  await moveTo(0.17);
  const earlyDay = await tip.textContent();
  await moveTo(0.91);
  await expect(tip).not.toHaveText(earlyDay ?? "");
  const card = (await tip.boundingBox())!;
  expect(card.x).toBeGreaterThanOrEqual(plot.x - 1);
  expect(card.x + card.width).toBeLessThanOrEqual(plot.x + plot.width + 1);
  await page.mouse.move(plot.x, plot.y + plot.height + 10);
  await expect(tip).toBeHidden();
});

test.describe("the chart on a touch screen", () => {
  test.use({ hasTouch: true, viewport: { width: 360, height: 740 } });

  test("a tap keeps the point visible until the user taps away", async ({ page }) => {
    await page.goto("/");
    const chart = block(page).getByRole("img", { name: chartName });
    // The stopped transfer above the block arrives after it and moves it down: measure once it is there.
    await expect(page.getByTestId("lane-stuck-notice")).toBeVisible();
    // Centred: at the bottom edge a tap would land on the tab bar over it.
    await chart.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await page.locator("#boot").waitFor({ state: "detached" });
    const plot = (await chart.boundingBox())!;
    const tip = chart.locator("[data-slot=trend-tooltip]");
    await page.touchscreen.tap(plot.x + plot.width - 2, plot.y + plot.height / 2);
    await expect(tip).toBeVisible();
    const card = (await tip.boundingBox())!;
    expect(card.x + card.width).toBeLessThanOrEqual(plot.x + plot.width + 1);
    expect(card.y).toBeGreaterThan(plot.y + plot.height);
    await page.touchscreen.tap(plot.x + plot.width / 2, plot.y - 15);
    await expect(tip).toBeHidden();
  });
});

test("an account that never bought: one calm line and the next step, no figures", async ({ page }) => {
  await page.goto("/?mock=empty");
  const status = block(page);
  await expect(status.getByText(t("home.summary.nothingBought"), { exact: true })).toBeVisible();
  await expect(status.getByText(t("home.stats.emptyCreate"))).toBeVisible();
  await expect(status.getByRole("link", { name: t("home.brief.newStrategy") })).toHaveAttribute("href", "/strategies?new=1");
  await expect(status.getByRole("img", { name: chartName })).toHaveCount(0);
  await expect(status.getByRole("term")).toHaveCount(0);
  await expect(status).not.toContainText("NaN");
});

test("the strategies in brief appear in the block only when the Strategies block is not on Home", async ({ page }) => {
  await page.goto("/");
  const status = block(page);
  await expect(status.getByRole("img", { name: chartName })).toBeVisible();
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
