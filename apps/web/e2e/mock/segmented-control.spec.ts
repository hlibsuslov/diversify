import type { Locator } from "@playwright/test";
import { openAccountMenu } from "../support/app.ts";
import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

/** How far the tile is from the chosen segment, in px over its four sides. */
const tileOffset = (control: Locator) =>
  control.evaluate((track) => {
    const tile = track.querySelector('[data-slot="segmented-control-indicator"]')!.getBoundingClientRect();
    const chosen = track.querySelector('[aria-checked="true"]')!.getBoundingClientRect();
    return Math.max(...(["left", "top", "width", "height"] as const).map((side) => Math.abs(tile[side] - chosen[side])));
  });

test("segmented control: the tile glides to the chosen segment, by mouse and by keyboard, and the choice can't be cleared", async ({ page }) => {
  await page.goto("/portfolio");
  const range = page.getByRole("radiogroup", { name: t("portfolio.rangeLabel") });
  const segment = (key: "7" | "30" | "all") => range.getByRole("radio", { name: t(`portfolio.ranges.${key}`), exact: true });
  await expect(segment("all")).toBeChecked();
  expect(await tileOffset(range), "in place on the first paint").toBeLessThan(1);

  await range.evaluate((track) => {
    track.addEventListener("transitionrun", (e: TransitionEventInit & Event) =>
      track.setAttribute("data-moved", `${track.getAttribute("data-moved") ?? ""} ${e.propertyName}`),
    );
  });
  await segment("7").click();
  await expect(segment("7")).toBeChecked();
  await expect(range).toHaveAttribute("data-moved", /translate/);
  await expect.poll(() => tileOffset(range)).toBeLessThan(1);

  await segment("7").click();
  await expect(segment("7"), "pressing it again keeps it").toBeChecked();

  await page.keyboard.press("ArrowRight");
  await expect(segment("30")).toBeFocused();
  await page.keyboard.press("Space");
  await expect(segment("30")).toBeChecked();
  await expect.poll(() => tileOffset(range)).toBeLessThan(1);
});

test("segmented control on a phone: a row too long scrolls inside itself and brings the choice into view", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto("/portfolio");
  const kinds = page.getByRole("radiogroup", { name: t("portfolio.kindLabel") });
  await expect(kinds).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
  await kinds.getByRole("radio").first().focus();
  await page.keyboard.press("End");
  const last = kinds.getByRole("radio").last();
  await expect(last).toBeFocused();
  await page.keyboard.press("Space");
  await expect(last).toBeChecked();
  await expect(last).toBeInViewport({ ratio: 0.99 });
  await expect.poll(() => tileOffset(kinds)).toBeLessThan(1);
});

test("the account menu wears the same control on its own menu items", async ({ page }) => {
  await page.goto("/portfolio");
  const menu = await openAccountMenu(page);
  const theme = menu.getByRole("group", { name: t("theme.title") });
  await theme.getByRole("menuitemradio", { name: t("theme.dark") }).click();
  await expect(theme.getByRole("menuitemradio", { name: t("theme.dark") })).toBeChecked();
  await expect.poll(() => tileOffset(theme)).toBeLessThan(1);
});

test("a long row of choices does not push its dialog wider than the phone", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("diversify-locale", "uk"));
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto("/wallets");
  const add = t("wallets.create.add", undefined, "uk");
  await page.getByRole("button", { name: add }).first().click();
  const dialog = page.getByRole("dialog", { name: add });
  await expect(dialog.getByRole("radiogroup", { name: add })).toBeVisible();
  expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
});
