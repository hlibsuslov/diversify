import type { Page } from "@playwright/test";
import { chooseStrategySection } from "../support/app.ts";
import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

// When a strategy buys: the simple clock, and the longer form with several days and times and a time zone behind one link.
// The page's clock is Thursday 17 December 2026, noon UTC (playwright.config.ts); the viewer is in UTC.

const NAME = "Daily BNB DeFi";

async function openTiming(page: Page) {
  await page.goto("/strategies");
  await page.getByRole("button", { name: NAME, exact: true }).click();
  const dialog = page.getByRole("dialog", { name: NAME });
  await dialog.getByRole("tab", { name: t("strategies.dialog.tabSettings") }).click();
  await chooseStrategySection(dialog, "timing");
  return dialog;
}

test("a daily buy becomes one on several weekdays and times in Kyiv, and reads back the same", async ({ page }) => {
  const dialog = await openTiming(page);
  const more = dialog.getByRole("button", { name: t("strategies.calendar.more") });
  const zone = dialog.getByRole("button", { name: t("strategies.calendar.zone"), exact: true });

  await test.step("the simple form says the next run and keeps the rest behind a link", async () => {
    await expect(dialog.getByText("Next: Fri, Dec 18, 12:00")).toBeVisible();
    await expect(zone).toHaveCount(0);
    await more.click();
    // Nothing changed yet: the same time, in UTC.
    await expect(dialog.getByText("Next: Fri, Dec 18, 12:00")).toBeVisible();
  });

  await test.step("days, times and a zone", async () => {
    await dialog.getByRole("combobox", { name: t("strategies.calendar.unit") }).click();
    await page.getByRole("option", { name: t("strategies.period.week"), exact: true }).click();
    const days = dialog.getByRole("toolbar", { name: t("strategies.calendar.days") });
    await expect(days.getByRole("button", { name: t("strategies.weekday.mon") })).toHaveAttribute("aria-pressed", "true");
    await days.getByRole("button", { name: t("strategies.weekday.fri") }).click();
    await dialog.getByLabel(t("strategies.calendar.timeN", { n: 1 })).fill("09:00");
    await dialog.getByRole("button", { name: t("strategies.calendar.addTime") }).click();
    await dialog.getByLabel(t("strategies.calendar.timeN", { n: 2 })).fill("18:30");
    await zone.click();
    await page.getByPlaceholder(t("strategies.calendar.findZone")).fill("kyiv");
    await page.getByRole("option", { name: "Europe/Kyiv" }).click();
    await expect(zone).toContainText("Europe/Kyiv");
    await expect(dialog.getByText("Next: Fri, Dec 18, 07:00 (Fri 09:00 Kyiv)")).toBeVisible();
  });

  await test.step("saved, the strategy says it in words", async () => {
    await dialog.getByRole("button", { name: t("strategies.dialog.saveChanges") }).click();
    await expect(dialog).toBeHidden();
    await page.getByRole("button", { name: NAME, exact: true }).click();
    await expect(dialog.getByText("Mon, Fri · 09:00, 18:30 Kyiv")).toBeVisible();
    await expect(dialog.getByText(/\(Fri 09:00 Kyiv\)/)).toBeVisible();
    await dialog.getByRole("tab", { name: t("strategies.dialog.tabSettings") }).click();
    await chooseStrategySection(dialog, "timing");
    await expect(dialog.getByLabel(t("strategies.calendar.timeN", { n: 2 }))).toHaveValue("18:30");
  });
});

test("a schedule that never runs is refused on its field", async ({ page }) => {
  const dialog = await openTiming(page);
  await dialog.getByRole("button", { name: t("strategies.calendar.more") }).click();
  await dialog.getByRole("combobox", { name: t("strategies.calendar.unit") }).click();
  await page.getByRole("option", { name: t("strategies.period.week"), exact: true }).click();
  const monday = dialog.getByRole("toolbar", { name: t("strategies.calendar.days") }).getByRole("button", { name: t("strategies.weekday.mon") });
  await monday.click();
  await dialog.getByRole("button", { name: t("strategies.dialog.saveChanges") }).click();
  await expect(dialog.getByText(t("strategies.errors.calDays"))).toBeVisible();
  await expect(monday).toBeFocused();
  await monday.click();
  await expect(dialog.getByText(t("strategies.errors.calDays"))).toBeHidden();
});

test("every second week is counted from a date", async ({ page }) => {
  const dialog = await openTiming(page);
  await dialog.getByRole("button", { name: t("strategies.calendar.more") }).click();
  const anchor = dialog.getByLabel(t("strategies.calendar.countedFrom"));
  await expect(anchor).toHaveCount(0);
  await dialog.getByRole("combobox", { name: t("strategies.calendar.unit") }).click();
  await page.getByRole("option", { name: t("strategies.period.week"), exact: true }).click();
  await dialog.getByRole("textbox", { name: t("strategies.scheduleForm.every") }).fill("2");
  await expect(anchor).toHaveValue("2026-12-17");
  // This week counts, and its Monday has passed: the one after next.
  await expect(dialog.getByText("Next: Mon, Dec 28, 12:00")).toBeVisible();
  await anchor.fill("2026-12-24");
  await expect(dialog.getByText("Next: Mon, Dec 21, 12:00")).toBeVisible();
});

test("the longest form fits a 360 px phone", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  const dialog = await openTiming(page);
  await dialog.getByRole("button", { name: t("strategies.calendar.more") }).click();
  const unit = dialog.getByRole("combobox", { name: t("strategies.calendar.unit") });
  for (const period of ["week", "month"] as const) {
    await unit.click();
    await page.getByRole("option", { name: t(`strategies.period.${period}`), exact: true }).click();
    const days = dialog.getByRole("toolbar", { name: t("strategies.calendar.days") });
    await expect(days.getByRole("button")).toHaveCount(period === "week" ? 7 : 31);
    const box = (await days.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(360);
    const wide = await dialog.evaluate((node) => Math.max(0, ...[...node.querySelectorAll("*")].map((el) => el.getBoundingClientRect().right)));
    expect(wide, `${period}: something sticks out`).toBeLessThanOrEqual(360);
  }
});
