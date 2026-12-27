import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

test("on a phone the pages have no figure of their own; a search that found nothing has one", async ({ page }) => {
  const mascot = page.getByRole("main").locator("[data-mascot]");
  await page.goto("/portfolio");
  await expect(page.getByText(t("portfolio.worthNow"), { exact: true })).toBeVisible();
  await expect(mascot).toHaveCount(0);
  await page.goto("/strategies/tokens?q=zzzz");
  await expect(page.getByText(t("tokens.page.noMatch"))).toBeVisible();
  await expect(mascot).toHaveAttribute("data-mascot", "look");
});
