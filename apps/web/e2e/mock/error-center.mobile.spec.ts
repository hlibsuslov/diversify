import { expect, test } from "../support/fixtures.ts";

// Runs in the "mobile" project, at the narrowest width the panel supports.
test.use({ viewport: { width: 360, height: 760 } });

test("phone: the error index, a strategy's problems and a suggested limit fit the screen", async ({ page }) => {
  const fits = async () =>
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await page.goto("/help/errors?mock=errors");
  await expect(page.getByTestId("errors-own")).toBeVisible();
  await fits();
  await page.goto("/strategies?edit=s_sol&mock=errors");
  await expect(page.getByTestId("strategy-health")).toBeVisible();
  await fits();
  await page.goto("/strategies?edit=s_mix&set=stockRules.maxPremiumPct&value=5&mock=errors");
  await expect(page.locator("#s-stock-premium")).toHaveValue("5");
  await fits();
});
