import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

// A failure shows its public code (DVF-…) next to its text; the code opens the help page at its entry, and Back returns.

test("a failed buy's code opens what it means, and Back returns to the activity", async ({ page }) => {
  await page.goto("/activity");
  const batch = page.locator('[data-feed-row="batch-batch_act_partial"]');
  await batch.locator("> div > button").click();
  const code = batch.getByRole("link", { name: new RegExp(t("help.errors.open", { code: "DVF-BUY-004" })) });
  await expect(code).toHaveText("DVF-BUY-004");
  await code.click();
  await expect(page).toHaveURL(/\/help\/errors#DVF-BUY-004$/);
  await expect(page.getByRole("heading", { level: 1, name: t("help.errors.title") })).toBeVisible();
  const entry = page.locator('[id="DVF-BUY-004"]');
  await expect(entry).toBeInViewport();
  await expect(entry).toContainText("Price moved (slippage)");
  await page.getByRole("link", { name: t("common.back") }).click();
  await expect(page).toHaveURL(/\/activity$/);
});

test("the help index lists the error codes, grouped by area", async ({ page }) => {
  await page.goto("/help");
  await page.getByRole("link", { name: new RegExp(t("help.errors.title")) }).click();
  await expect(page).toHaveURL(/\/help\/errors$/);
  await expect(page.getByRole("heading", { level: 2, name: t("help.errors.areas.BRG") })).toBeVisible();
  await expect(page.locator('[id="DVF-RPC-001"]')).toContainText("RPC rate limit");
});
