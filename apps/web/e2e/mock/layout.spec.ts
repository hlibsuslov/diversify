import { expect, test } from "../support/fixtures.ts";
import { t, tPattern } from "../support/i18n.ts";

// Every page column is centered on the axis of the header tabs: a page narrower than the frame never hugs the left edge.
const PAGES = ["/", "/strategies", "/wallets", "/wallets/destinations", "/wallets/security", "/settings", "/settings/advanced", "/help", "/help/rpc"];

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

for (const width of [1440, 1920, 3440]) {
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

test("on a 21:9 screen a wide page uses the width, on the same axis as the header", async ({ page }) => {
  await page.setViewportSize({ width: 3440, height: 1440 });
  for (const path of ["/", "/portfolio", "/strategies", "/strategies/baskets", "/strategies/tokens", "/wallets"]) {
    await page.goto(path);
    const column = page.locator("main > *").first();
    await expect(column).toBeVisible();
    const widths = await Promise.all(
      [column, page.getByRole("banner").locator("> div")].map((el) => el.evaluate((node) => node.getBoundingClientRect().width)),
    );
    expect(widths[0], `${path} is wide`).toBeGreaterThan(3000);
    // The header box includes its gutters, the page column does not.
    expect(widths[1], `${path} shares the frame`).toBeGreaterThanOrEqual(widths[0] ?? 0);
  }
});
