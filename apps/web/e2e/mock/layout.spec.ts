import { expect, test } from "../support/fixtures.ts";
import { t, tPattern } from "../support/i18n.ts";

// Every page column is centered on the axis of the header tabs: a page narrower than the frame never hugs the left edge.
const PAGES = ["/", "/strategies", "/wallets", "/wallets/destinations", "/wallets/security", "/settings", "/settings/trading", "/help", "/help/rpc"];

test("the shared header keeps just the privacy and account buttons at desktop and phone widths", async ({ page }) => {
  const header = page.getByRole("banner");
  const privacy = header.getByRole("button", { name: t("privacy.hide") });
  const account = header.getByRole("button", { name: tPattern("account.menuLabel") });
  for (const width of [1440, 360]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/settings");
    await expect(privacy).toBeInViewport();
    await expect(account).toBeInViewport();
    await expect(header.getByRole("button").or(header.getByRole("status"))).toHaveCount(2);
  }
});

for (const width of [1440, 1920]) {
  test(`at ${width}px every page column is centered`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    for (const path of PAGES) {
      await page.goto(path);
      const column = page.locator("main > *").first();
      await expect(column).toBeVisible();
      const margins = await column.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return { left: r.left, right: document.documentElement.clientWidth - r.right };
      });
      expect(Math.abs(margins.left - margins.right), `${path} is centered`).toBeLessThanOrEqual(1);
    }
  });
}

test("past a laptop the column grows once, stops and keeps the composition of the page", async ({ page }) => {
  const header = page.getByRole("banner").locator("> div");
  const column = page.locator("main > *").first();
  const box = (el: typeof column) => el.evaluate((node) => node.getBoundingClientRect().toJSON() as DOMRect);
  /** How many tracks each grid of the page has: what is side by side (`auto-fit` keeps empty ones at 0px). */
  const grids = () =>
    page.locator("main *").evaluateAll((all) =>
      all.flatMap((el) => {
        const style = getComputedStyle(el);
        return style.display === "grid" && el.getClientRects().length ? [style.gridTemplateColumns.split(" ").filter((track) => track !== "0px").length] : [];
      }),
    );
  for (const path of ["/", "/portfolio", "/wallets"]) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(path);
    await expect(column).toBeVisible();
    await expect(page.locator('main [data-slot="skeleton"]')).toHaveCount(0);
    const laptop = await grids();
    const widths: number[] = [];
    for (const width of [1920, 3440]) {
      await page.setViewportSize({ width, height: 1440 });
      await expect.poll(grids, { message: `${path} at ${width}px is composed as at 1440px` }).toEqual(laptop);
      const [inner, outer] = [await box(column), await box(header)];
      expect(
        Math.abs(inner.left - ((await page.evaluate(() => document.documentElement.clientWidth)) - inner.right)),
        `${path} is centered`,
      ).toBeLessThanOrEqual(1);
      expect(Math.abs(inner.x + inner.width / 2 - (outer.x + outer.width / 2)), `${path} shares the axis of the header`).toBeLessThanOrEqual(1);
      expect(outer.width - inner.width, `${path} is as wide as the header's content`).toBeLessThanOrEqual(90);
      widths.push(inner.width);
    }
    expect(widths[1], `${path} stops growing`).toBe(widths[0]);
  }
});
