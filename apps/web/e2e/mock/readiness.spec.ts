import { expect, test } from "../support/fixtures.ts";
import { t, tPlural } from "../support/i18n.ts";

// A strategy says per basket token whether the next batch buys it, and why one waits: grouped by reason first.

test("token readiness: a strategy shows how many tokens are ready and why the others wait", async ({ page }) => {
  await page.goto("/strategies");
  await page.getByRole("button", { name: "Forward blue chips to cold storage", exact: true }).click();
  const readiness = page.getByRole("region", { name: t("strategies.readiness.title") });
  await expect(readiness.getByText(t("strategies.readiness.summary", { ready: 0, total: 3 }))).toBeVisible();
  const waiting = readiness.getByRole("list", { name: t("strategies.readiness.waiting") });
  // One line per reason; the tokens behind it on demand.
  const group = waiting.getByText(tPlural("strategies.readiness.group", 3, { state: t("strategies.readiness.state.accumulating") }));
  await expect(group).toBeVisible();
  await expect(waiting.getByRole("listitem")).toHaveCount(1);
  await group.click();
  await expect(waiting.getByRole("listitem")).toHaveCount(4);
});

test("token readiness: a strategy with money in its pot has every token ready", async ({ page }) => {
  await page.goto("/strategies");
  await page.getByRole("button", { name: "Daily stocks and blue chips", exact: true }).click();
  const readiness = page.getByRole("region", { name: t("strategies.readiness.title") });
  await expect(readiness.getByText(t("strategies.readiness.summary", { ready: 3, total: 3 }))).toBeVisible();
  await expect(readiness.getByRole("list")).toHaveCount(0);
});
