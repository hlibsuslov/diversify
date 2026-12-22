import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

// A failure reads as an icon and a plain title; hover shows the cause, Details what to do, the code comes last
// (docs/design/error-display.md). ?mock=errors fails the same way on several buys and chains.

test("an open batch groups the same failure once, with a count; hover explains it, Details tells what to do", async ({ page }) => {
  await page.goto("/activity?mock=errors");
  const batch = page.locator('[data-feed-row="batch-batch_act_errors_sol"]');
  await batch.locator("> div > button").click();
  const groups = batch.getByTestId("error-groups");
  await expect(groups).toBeVisible();
  const noRoute = groups.locator('[data-code="DVF-BUY-001"]');
  await expect(noRoute).toContainText("No route for this token");
  await expect(noRoute).toContainText("×2");
  const busy = groups.locator('[data-code="DVF-RPC-001"]');
  await expect(busy).toContainText("Network node is busy");
  // The code itself is not on the row.
  await expect(groups).not.toContainText("DVF-");

  // A kind that usually retries, on a buy that has failed: it says it stopped. Leaving closes it without taking the focus.
  await busy.hover();
  await expect(page.getByTestId("error-popover")).toContainText(t("help.errors.over"));
  await page.mouse.move(0, 0);
  await expect(page.getByTestId("error-popover")).toBeHidden();
  await expect(busy).not.toBeFocused();

  await noRoute.hover();
  const popover = page.getByTestId("error-popover");
  await expect(popover).toBeVisible();
  await expect(popover).toContainText("No venue on this chain trades this token");
  // The token would be checked again, but these buys have failed: this attempt has stopped.
  await expect(popover).toContainText(t("help.errors.over"));
  // Hover doesn't take the focus away.
  await expect(popover).not.toBeFocused();

  await popover.getByRole("button", { name: t("help.errors.details") }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "No route for this token" })).toBeVisible();
  await expect(dialog).toContainText("2 times");
  await expect(dialog.getByRole("link", { name: t("help.errors.fixIn.basket") })).toHaveAttribute("href", "/strategies/baskets");
  const original = dialog.getByText("Jupiter quote failed (HTTP 400): No routes found");
  await expect(original).toBeHidden();
  await dialog.getByText(t("help.errors.original")).click();
  await expect(original).toBeVisible();
  await expect(dialog).toContainText("DVF-BUY-001");
  await dialog.getByRole("link", { name: t("help.errors.allCodes") }).click();
  await expect(page).toHaveURL(/\/help\/errors#DVF-BUY-001$/);
  await expect(page.locator('[id="DVF-BUY-001"]')).toBeInViewport();
  await page.getByRole("link", { name: t("common.back") }).click();
  await expect(page).toHaveURL(/\/activity\?mock=errors$/);
});

test("Home's failed-buys notice names each failure once, across chains", async ({ page }) => {
  await page.goto("/?mock=errors");
  const groups = page.getByTestId("error-groups").first();
  const noRoute = groups.locator('[data-code="DVF-BUY-001"]');
  await expect(noRoute).toContainText("×3");
  await expect(noRoute).toContainText("Solana");
  await expect(noRoute).toContainText("BNB Chain");

  // Details opened from a hover: closing it gives the focus back to the notice, though the popover is gone.
  await noRoute.hover();
  await page
    .getByTestId("error-popover")
    .getByRole("button", { name: t("help.errors.details") })
    .click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(noRoute).toBeFocused();
});

test("a single failed buy shows its plain title, not its code", async ({ page }) => {
  await page.goto("/activity");
  const batch = page.locator('[data-feed-row="batch-batch_act_partial"]');
  await batch.locator("> div > button").click();
  const notice = batch.locator('[data-code="DVF-BUY-004"]').first();
  await expect(notice).toBeVisible();
  await notice.click();
  await expect(page.getByTestId("error-popover")).toContainText("Price moved (slippage)");
});

test("the help index lists the error codes, grouped by area, title first", async ({ page }) => {
  await page.goto("/help");
  await page.getByRole("link", { name: new RegExp(t("help.errors.title")) }).click();
  await expect(page).toHaveURL(/\/help\/errors$/);
  await expect(page.getByRole("heading", { level: 2, name: t("help.errors.areas.BRG") })).toBeVisible();
  await expect(page.locator('[id="DVF-RPC-001"]')).toContainText("Network node is busy");
});
