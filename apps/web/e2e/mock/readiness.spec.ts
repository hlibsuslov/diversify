import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

// A strategy says per basket token whether the next batch buys it, and why one waits: grouped by reason first.

test("token readiness: a strategy shows how many tokens are ready and why the others wait", async ({ page }) => {
  await page.goto("/strategies");
  await page.getByRole("button", { name: "Forward blue chips to cold storage", exact: true }).click();
  const readiness = page.getByRole("region", { name: t("strategies.readiness.title") });
  await expect(readiness.getByRole("meter", { name: t("strategies.readiness.summary", { ready: 0, total: 3 }) })).toBeVisible();
  const waiting = readiness.getByRole("list", { name: t("strategies.readiness.waiting") });
  // One line per reason with its count, in the panel's words; the tokens behind it on demand.
  const group = waiting.getByRole("listitem").filter({ hasText: t("strategies.readiness.label.accumulating") });
  await expect(group).toHaveCount(1);
  await expect(group).toContainText("3");
  await expect(waiting.getByRole("listitem")).toHaveCount(1);
  await group.getByText(t("strategies.readiness.label.accumulating")).click();
  await expect(waiting.getByRole("listitem")).toHaveCount(4);
  // The engine's own wording is never on the face of the card, only in Technical details.
  await expect(readiness.getByText(t("wallets.transfer.technicalDetails"))).toBeVisible();
});

test("token readiness: a strategy with money in its pot has every token ready", async ({ page }) => {
  await page.goto("/strategies");
  // (The stocks strategy has TSLAx set aside for its premium, see the pricing policy scenarios.)
  await page.getByRole("button", { name: "Daily BNB DeFi", exact: true }).click();
  const readiness = page.getByRole("region", { name: t("strategies.readiness.title") });
  await expect(readiness.getByRole("meter", { name: t("strategies.readiness.summary", { ready: 2, total: 2 }) })).toBeVisible();
  await expect(readiness).toContainText(t("strategies.readiness.allReady"));
  await expect(readiness.getByRole("list", { name: t("strategies.readiness.waiting") })).toHaveCount(0);
  await expect(readiness.getByRole("list", { name: t("strategies.overview.assets") }).getByRole("listitem")).toHaveCount(2);
});
