import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

// Issue #64: a token with no market on its chain (KYIVx, Kyivstar xStock on Solana: Jupiter answers "No routes found") is
// explained at once on the strategy, with the way to act on it, instead of waiting for hours behind a bare "no route".

test("KYIVx with no market on Solana: the strategy says so at once and opens the basket to change or remove it", async ({ page }) => {
  await page.goto("/strategies");
  await page.getByRole("button", { name: "Solana majors at $20", exact: true }).click();
  const readiness = page.getByRole("region", { name: t("strategies.readiness.title") });
  const group = readiness.getByRole("listitem").filter({ hasText: t("strategies.readiness.label.no_route") });
  await expect(group).toHaveCount(1);
  // Visible without opening anything: what it means on this chain and what to do.
  await expect(group.getByText(t("liquidity.status.no_market.meaning", { chain: "Solana" }), { exact: false })).toBeVisible();
  await expect(group.getByText(t("liquidity.status.no_market.todo"), { exact: false })).toBeVisible();
  // The tokens behind it on demand, with when it is checked again.
  await group.getByText(t("strategies.readiness.label.no_route")).click();
  await expect(group.getByText("KYIVx")).toBeVisible();

  await group.getByRole("link", { name: t("liquidity.status.editBasket") }).click();
  await expect(page).toHaveURL(/\/strategies\/baskets$/);
  const dialog = page.getByRole("dialog", { name: t("baskets.dialog.editTitle") });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("KYIVx");
});

test("normal waiting adds no advice line", async ({ page }) => {
  await page.goto("/strategies");
  await page.getByRole("button", { name: "Forward blue chips to cold storage", exact: true }).click();
  const readiness = page.getByRole("region", { name: t("strategies.readiness.title") });
  await expect(readiness.getByRole("list", { name: t("strategies.readiness.waiting") })).toBeVisible();
  await expect(readiness.getByRole("link", { name: t("liquidity.status.editBasket") })).toHaveCount(0);
});
