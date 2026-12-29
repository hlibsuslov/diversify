import type { Page } from "@playwright/test";
import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

/** The toolbar of Strategies, Baskets and Tokens: two modes in the true centre, Tokens beside them, one action in one place. */

const nav = (page: Page) => page.getByRole("navigation", { name: t("strategies.nav.label") });
const link = (page: Page, key: "strategies" | "baskets" | "tokens") => nav(page).getByRole("link", { name: t(`strategies.nav.${key}`) });
const newStrategy = (page: Page) => page.getByRole("button", { name: t("home.brief.newStrategy") });
const newBasket = (page: Page) => page.getByRole("button", { name: t("baskets.page.newBasket") });

test("strategies toolbar: the modes and Tokens keep their addresses, and Back walks through them", async ({ page }) => {
  await page.goto("/strategies");
  await expect(link(page, "strategies")).toHaveAttribute("aria-current", "page");
  await expect(newStrategy(page)).toBeVisible();
  await expect(newBasket(page)).toHaveCount(0);

  await link(page, "baskets").click();
  await expect(page).toHaveURL(/\/strategies\/baskets$/);
  await expect(link(page, "baskets")).toHaveAttribute("aria-current", "page");
  await expect(newBasket(page)).toBeVisible();
  await expect(newStrategy(page)).toHaveCount(0);

  // Tokens is a page of its own: neither mode is chosen, and both are one press away.
  await link(page, "tokens").click();
  await expect(page).toHaveURL(/\/strategies\/tokens$/);
  await expect(link(page, "tokens")).toHaveAttribute("aria-current", "page");
  await expect(nav(page).locator("[aria-current=page]")).toHaveCount(1);
  await expect(page.getByRole("button", { name: t("tokens.import.trigger") })).toBeVisible();
  await expect(page.getByRole("button", { name: t("tokens.page.sync") })).toBeVisible();

  await page.goBack();
  await expect(link(page, "baskets")).toHaveAttribute("aria-current", "page");
  await link(page, "strategies").press("Enter");
  await expect(page).toHaveURL(/\/strategies$/);
});

for (const width of [320, 390, 768, 1440]) {
  test(`strategies toolbar at ${width} px: the modes stay in the centre, the action in its corner, nothing scrolls sideways`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const corner: number[] = [];
    for (const key of ["strategies", "baskets", "tokens"] as const) {
      await page.goto(key === "strategies" ? "/strategies" : `/strategies/${key}`);
      await expect(page.locator("main [role=status]")).toHaveCount(0);
      const modes = { from: await link(page, "strategies").boundingBox(), to: await link(page, "baskets").boundingBox() };
      expect(modes.from && modes.to && modes.from.width - modes.to.width, "segments differ in width").toBeCloseTo(0, 0);
      const centre = modes.from && modes.to ? (modes.from.x + modes.to.x + modes.to.width) / 2 : 0;
      const viewport = await page.evaluate(() => document.documentElement.clientWidth);
      expect(Math.abs(centre - viewport / 2), `${key}: the modes are off centre`).toBeLessThanOrEqual(1);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `${key} scrolls sideways`).toBeLessThanOrEqual(0);
      const action = key === "strategies" ? newStrategy(page) : key === "baskets" ? newBasket(page) : null;
      const box = await action?.boundingBox();
      if (box) corner.push(box.x + box.width, box.y);
      expect((await link(page, "tokens").boundingBox())?.height).toBeGreaterThanOrEqual(44);
    }
    expect(corner.slice(0, 2)).toEqual(corner.slice(2, 4));
  });
}

test("strategy layouts change column count and persist independently of wallets", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 920 });
  await page.goto("/strategies");
  const layout = (key: "cards" | "dense" | "list") => page.getByRole("radio", { name: t(`common.layout.${key}`), exact: true });
  const grid = page.locator("main [data-layout]");
  const columnCount = () => grid.evaluate((el) => new Set(Array.from(el.children, (c) => c.getBoundingClientRect().left)).size);
  await expect(layout("cards")).toBeChecked();
  await expect.poll(columnCount).toBe(2);
  await layout("cards").press("ArrowRight");
  await expect(layout("dense")).toBeFocused();
  await page.keyboard.press("Space");
  await expect(layout("dense")).toBeChecked();
  await expect.poll(columnCount).toBe(3);
  await page.reload();
  await expect(layout("dense")).toBeChecked();
  await expect.poll(columnCount).toBe(3);
  await layout("list").click();
  await expect.poll(columnCount).toBe(1);
  await page.goto("/wallets");
  await expect(layout("cards")).toBeChecked();
  await layout("dense").click();
  await page.goto("/strategies");
  await expect(layout("list")).toBeChecked();
  await page.setViewportSize({ width: 360, height: 800 });
  const name = "Weekly rotation from ETH and USDC";
  const rules = page.getByRole("button", { name: `${t("strategies.cards.rules")} · ${name}` });
  await rules.click();
  await expect(rules).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByRole("list", { name: t("strategies.cards.rules") })).toHaveCount(1);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
  await rules.click();
  await expect(rules).toHaveAttribute("aria-expanded", "false");
  await page.getByRole("button", { name: t("strategies.card.more", { name }) }).click();
  await expect(page.getByRole("menu")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name, exact: true }).click();
  await expect(page.getByRole("dialog", { name })).toBeVisible();
});

test("switching back to cards restores the single-strategy preview", async ({ page }) => {
  await page.goto("/strategies?mock=strategies-1");
  const rules = page.getByRole("list", { name: t("strategies.cards.rules") });
  await expect(rules).toBeVisible();
  await page.getByRole("radio", { name: t("common.layout.list"), exact: true }).click();
  await expect(rules).toHaveCount(0);
  await page.getByRole("radio", { name: t("common.layout.cards"), exact: true }).click();
  await expect(rules).toBeVisible();
  await expect(page.getByRole("button", { name: t("strategies.card.edit"), exact: true })).toBeVisible();
});
