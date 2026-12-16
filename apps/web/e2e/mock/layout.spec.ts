import { expect, test } from "../support/fixtures.ts";

// Every page column is centered on the axis of the header tabs: a page narrower than the frame never hugs the left edge.
const PAGES = ["/", "/strategies", "/wallets", "/wallets/destinations", "/wallets/security", "/settings", "/settings/advanced", "/help", "/help/rpc"];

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
