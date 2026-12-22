import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

// Runs in the "mobile" project. A phone has no hover: a tap opens the explanation, Details the full sheet.
test.use({ viewport: { width: 360, height: 760 } });

test("phone: a tap on a grouped failure explains it, Details fits the screen", async ({ page }) => {
  await page.goto("/activity?mock=errors");
  const batch = page.locator('[data-feed-row="batch-batch_act_errors_sol"]');
  await batch.locator("> div > button").click();
  const noRoute = batch.getByTestId("error-groups").locator('[data-code="DVF-BUY-001"]');
  await noRoute.tap();
  const popover = page.getByTestId("error-popover");
  await expect(popover).toContainText("No venue on this chain trades this token");
  await popover.getByRole("button", { name: t("help.errors.details") }).tap();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "No route for this token" })).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  const box = await dialog.boundingBox();
  expect(box && box.x >= 0 && box.x + box.width <= 360).toBe(true);
});
