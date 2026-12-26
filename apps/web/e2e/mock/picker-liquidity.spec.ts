import type { Locator, Page } from "@playwright/test";
import { pickerOption, tokenPicker } from "../support/basket.ts";
import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

/** The token list's liquidity: one badge a row, its details in one window beside it (a sheet on a phone), and never a pick by accident. */

async function openPicker(page: Page): Promise<Locator> {
  await page.goto("/strategies/baskets");
  await page
    .getByRole("button", { name: t("baskets.page.newBasket") })
    .first()
    .click();
  await page
    .getByRole("dialog", { name: t("baskets.dialog.newTitle") })
    .getByRole("button", { name: t("baskets.dialog.addToken") })
    .click();
  const picker = tokenPicker(page);
  await picker.getByRole("radio", { name: t("baskets.page.allChains"), exact: true }).click();
  return picker;
}

/** A row's badge by its symbol: the badge's name goes on with the whole status. */
const badge = (picker: Locator, symbol: string) => picker.locator(`button[aria-label^="${t("liquidity.details.open", { symbol, label: "" }).trim()}"]`);
const details = (page: Page) => page.getByRole("dialog", { name: t("liquidity.details.title") });

test("picker liquidity: the badge opens the details beside it, and the list stays as it was", async ({ page }) => {
  const picker = await openPicker(page);
  const search = picker.getByRole("combobox", { name: t("pickers.dialog.search") });
  await search.fill("nvidia");
  const row = pickerOption(picker, "NVDAx");
  await expect(badge(picker, "NVDAx")).toHaveText(t("liquidity.deep"));
  // The heading names the company, the row its issuer and network.
  await expect(row).toContainText("xStocks");
  await expect(row).toContainText("BNB Chain");

  // Measured now: while the details are open, the list behind them is hidden from the accessibility tree.
  const other = await pickerOption(picker, "NVDAon").first().boundingBox();

  await test.step("pressing it shows what the row no longer says, and picks nothing", async () => {
    await badge(picker, "NVDAx").click();
    const window = details(page);
    for (const key of ["status", "depth", "pools", "share", "checked"] as const) {
      await expect(window.getByText(t(`liquidity.details.${key}`), { exact: true })).toBeVisible();
    }
    const box = await window.boundingBox();
    expect(box && box.width).toBeLessThanOrEqual(330);
  });

  await test.step("a press outside closes only the details, even on another row", async () => {
    if (!other) throw new Error("the NVDAon row has no box");
    await page.mouse.click(other.x + 120, other.y + other.height / 2);
    await expect(details(page)).toBeHidden();
    await expect(row).toHaveAttribute("aria-selected", "false");
    await expect(pickerOption(picker, "NVDAon").first()).toHaveAttribute("aria-selected", "false");
    await expect(picker).toBeVisible();
    await expect(badge(picker, "NVDAx")).toBeFocused();
  });

  await test.step("with the keyboard: Enter opens, Escape closes and gives the focus back, the arrows go to the next badge", async () => {
    await badge(picker, "NVDAx").press("Enter");
    await expect(details(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(details(page)).toBeHidden();
    await expect(picker).toBeVisible();
    await expect(badge(picker, "NVDAx")).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(badge(picker, "NVDAon").first()).toBeFocused();
    await expect(search).toHaveValue("nvidia");
  });

  await test.step("the row itself still picks", async () => {
    await row.click();
    await expect(row).toHaveAttribute("aria-selected", "true");
    await expect(details(page)).toBeHidden();
  });
});

test("picker liquidity: a token never measured says N/A, and its pools are not passed off as depth", async ({ page }) => {
  const picker = await openPicker(page);
  await picker.getByRole("combobox", { name: t("pickers.dialog.search") }).fill("cake");
  await expect(badge(picker, "CAKE")).toHaveText(t("liquidity.short.unknown"));
  await expect(badge(picker, "CAKE")).toHaveAccessibleName(new RegExp(t("liquidity.unknown")));
  await badge(picker, "CAKE").click();
  await expect(details(page)).toContainText(t("liquidity.unknown"));
  await expect(details(page)).toContainText(t("liquidity.details.poolsNote"));
  await expect(details(page).getByText(t("liquidity.details.depth"), { exact: true })).toHaveCount(0);
});

test.describe("on a phone", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test("picker liquidity: the details are a sheet that a swipe closes; the list keeps its place", async ({ page }) => {
    const picker = await openPicker(page);
    const badges = picker.locator("[data-liquidity-of]");
    await expect(badges.nth(12)).toBeAttached();
    await badges.nth(12).scrollIntoViewIfNeeded();
    const scroll = () => picker.getByRole("listbox").evaluate((el) => el.parentElement?.scrollTop ?? 0);
    const before = await scroll();
    expect(before).toBeGreaterThan(0);
    await badges.nth(12).tap();
    const sheet = details(page);
    await expect
      .poll(async () => {
        const box = await sheet.boundingBox();
        return box && [Math.round(box.x), Math.round(box.width), Math.round(box.y + box.height), box.height <= 844 * 0.7 + 1];
      })
      .toEqual([0, 390, 844, true]);

    await sheet.evaluate((el) => {
      const fire = (type: string, y: number) => {
        const touch = new Touch({ identifier: 1, target: el, clientX: 190, clientY: y });
        el.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, touches: type === "touchend" ? [] : [touch], changedTouches: [touch] }));
      };
      fire("touchstart", 600);
      fire("touchmove", 660);
      fire("touchmove", 740);
      fire("touchend", 740);
    });
    await expect(sheet).toBeHidden();
    await expect(picker).toBeVisible();
    expect(await scroll()).toBe(before);
    await expect(picker.locator('[role=option][aria-selected="true"]')).toHaveCount(0);
  });

  for (const width of [320, 390, 430]) {
    test(`picker liquidity at ${width} px: a badge is one line and never pushes the list sideways`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      const picker = await openPicker(page);
      await expect(picker.locator("[data-liquidity-of]").first()).toBeVisible();
      const list = await picker.getByRole("listbox").evaluate((el) => ({
        over: (el.parentElement?.scrollWidth ?? 0) - (el.parentElement?.clientWidth ?? 0),
        heights: [...el.querySelectorAll("[data-liquidity-of]")].map((b) => b.getBoundingClientRect().height),
      }));
      expect(list.over).toBeLessThanOrEqual(0);
      expect(Math.max(...list.heights)).toBeLessThanOrEqual(28);
    });
  }
});
