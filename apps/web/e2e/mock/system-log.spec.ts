import type { Page } from "@playwright/test";
import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

// Activity › System log on the dev mock: two independent filters (level, category), each one value at a time, and what the
// rows and their details show. The mock's categories come from the server's own rule (eventCategory in shared).

const levels = (page: Page) => page.getByRole("radiogroup", { name: t("activity.log.level") });
const categories = (page: Page) => page.getByRole("radiogroup", { name: t("activity.log.categoryLabel") });
const entries = (page: Page) => page.getByRole("listitem").filter({ has: page.locator("time") });

/** Every row on screen has this level badge (the badge shows the raw level, as the log writes it). */
async function expectOnlyLevel(page: Page, level: string) {
  await expect(entries(page).first()).toBeVisible();
  const badges = await entries(page).locator("[data-slot=badge]").allTextContents();
  expect(badges.length).toBeGreaterThan(0);
  expect(new Set(badges.map((b) => b.trim().toLowerCase()))).toEqual(new Set([level]));
}

test("the old /events link opens the log, a view of the Activity page named next to the transactions", async ({ page }) => {
  await page.goto("/events");
  await expect(page).toHaveURL(/\/activity\?log=1/);
  const view = page.getByRole("navigation", { name: t("activity.view") });
  await expect(view.getByRole("link", { name: t("activity.systemLog") })).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("heading", { name: t("activity.systemLog") })).toBeAttached();
  await expect(levels(page).getByRole("radio", { name: t("activity.log.allLevels") })).toHaveAttribute("aria-checked", "true");
  await expect(categories(page).getByRole("radio", { name: t("activity.log.allCategories") })).toHaveAttribute("aria-checked", "true");

  await view.getByRole("link", { name: t("activity.viewFeed") }).click();
  await expect(page).not.toHaveURL(/log=1/);
  await expect(view.getByRole("link", { name: t("activity.viewFeed") })).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("group", { name: t("activity.filter") })).toBeVisible();
});

test("level and category are separate filters: Debug on one never moves the other, and a pair that cannot match says why", async ({ page }) => {
  await page.goto("/activity?log=1");

  await test.step("Debug level: only debug rows, every category still allowed", async () => {
    await levels(page).getByRole("radio", { name: "Debug" }).click();
    await expect(categories(page).getByRole("radio", { name: t("activity.log.allCategories") })).toHaveAttribute("aria-checked", "true");
    await expect(page.getByText(t("activity.log.showingLevel", { level: "Debug" }))).toBeVisible();
    await expectOnlyLevel(page, "debug");
  });

  await test.step("the Debug category with the Debug level: the same entries, the level untouched", async () => {
    await categories(page)
      .getByRole("radio", { name: t("activity.log.category.debug") })
      .click();
    await expect(levels(page).getByRole("radio", { name: "Debug" })).toHaveAttribute("aria-checked", "true");
    await expectOnlyLevel(page, "debug");
  });

  await test.step("Debug level with System health matches nothing, and the empty state says why and offers a way out per filter", async () => {
    await categories(page)
      .getByRole("radio", { name: t("activity.log.category.system") })
      .click();
    await expect(page.getByText(t("activity.log.emptyFiltered"))).toBeVisible();
    await expect(page.getByText(t("activity.log.impossibleDebugLevel", { category: t("activity.log.category.system") }))).toBeVisible();
    await page.getByRole("button", { name: t("activity.log.allLevelsAction") }).click();
    // Only the level came off.
    await expect(levels(page).getByRole("radio", { name: t("activity.log.allLevels") })).toHaveAttribute("aria-checked", "true");
    await expect(categories(page).getByRole("radio", { name: t("activity.log.category.system") })).toHaveAttribute("aria-checked", "true");
    await expect(entries(page).first()).toBeVisible();
  });

  await test.step("Warn level with the Debug category matches nothing either", async () => {
    await levels(page).getByRole("radio", { name: "Warn" }).click();
    await categories(page)
      .getByRole("radio", { name: t("activity.log.category.debug") })
      .click();
    await expect(page.getByText(t("activity.log.impossibleDebugCategory", { level: "Warn" }))).toBeVisible();
    await page.getByRole("button", { name: t("activity.log.reset") }).click();
    await expect(levels(page).getByRole("radio", { name: t("activity.log.allLevels") })).toHaveAttribute("aria-checked", "true");
    await expect(categories(page).getByRole("radio", { name: t("activity.log.allCategories") })).toHaveAttribute("aria-checked", "true");
  });
});

test("warnings about system health: the sentence says what is kept and each row says its category", async ({ page }) => {
  await page.goto("/activity?log=1");
  // A quick second choice wins over the slower first answer.
  await levels(page).getByRole("radio", { name: "Error" }).click();
  await levels(page).getByRole("radio", { name: "Warn" }).click();
  await categories(page)
    .getByRole("radio", { name: t("activity.log.category.system") })
    .click();
  await expect(page.getByText(t("activity.log.showingBoth", { level: "Warn", category: t("activity.log.category.system") }))).toBeVisible();
  await expectOnlyLevel(page, "warn");
  const health = t("activity.log.category.system");
  await expect(entries(page).filter({ hasNotText: health })).toHaveCount(0);
  await expect(entries(page).filter({ hasText: "telegram" }).first()).toContainText("Polling failed: fetch failed");
});

test("details show what the entry carried, without the key in an RPC address or a secret field", async ({ page }) => {
  await page.goto("/activity?log=1");
  const rpc = entries(page).filter({ hasText: "monitor.rpc" }).first();
  // The message is the engine's own text, as written.
  await expect(rpc).toContainText("BNB Smart Chain RPC error: The request took too long to respond.");
  await rpc.getByRole("button", { name: t("activity.log.details") }).click();
  const details = rpc.locator("pre");
  await expect(details).toContainText("bsc-mainnet.rpc-provider.example");
  await expect(details).not.toContainText("2f4c9e8a7b6d5c4e3f2a1b0c9d8e7f6a");
  await expect(details).not.toContainText("mock-key-0f1e2d3c");
  await expect(page.getByText("mock-key-0f1e2d3c")).toHaveCount(0);
});
