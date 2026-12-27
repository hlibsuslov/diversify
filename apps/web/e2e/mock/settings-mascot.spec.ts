import type { Page } from "@playwright/test";
import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

/** The mascot beside a settings page's title: its own mood on arrival, eyes on the mouse, and an answer to what is done on the page. */

const figure = (page: Page) => page.locator("[data-settings-content] > header [data-mascot]");
const mark = (page: Page) => page.getByRole("link", { name: t("shell.homeLabel") }).locator("[data-mascot]");
/** Every mood both have had, in order: a reaction is over in a few seconds, and what must not happen is seen here too. */
const watch = (page: Page) =>
  page.evaluate(() => {
    const seen: string[] = [];
    Object.assign(window, { __moods: seen });
    new MutationObserver((changes) => {
      for (const { target } of changes) {
        const el = target as HTMLElement;
        seen.push(`${el.closest("header")?.parentElement?.hasAttribute("data-settings-content") ? "page" : "mark"}:${el.dataset.mascot}`);
      }
    }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ["data-mascot"] });
  });
const moods = (page: Page) => page.evaluate(() => (window as unknown as { __moods: string[] }).__moods);

test("settings mascot: a switch that is on gets a nod, one that is off a shrug, once the server has it; the mark stays out of it", async ({ page }) => {
  // Tall enough that the figure stays in sight beside the switch.
  await page.setViewportSize({ width: 1440, height: 1100 });
  await page.goto("/settings/buying?mock=nodes-ok");
  const venue = page.getByRole("switch").first();
  await expect(venue).not.toBeChecked();
  await expect(figure(page)).toHaveAttribute("data-mascot", "send");
  await watch(page);
  await venue.click();
  // Only asked so far: nothing is on.
  const question = page.getByRole("alertdialog");
  await expect(question).toBeVisible();
  expect(await moods(page)).not.toContain("page:nod");
  await question.getByRole("button").last().click();
  await expect(figure(page)).toHaveAttribute("data-mascot", "nod");
  await expect(venue).toBeChecked();
  await venue.click();
  await expect(figure(page)).toHaveAttribute("data-mascot", "shrug");
  await expect(venue).not.toBeChecked();
  expect((await moods(page)).filter((m) => /^mark:(nod|shrug)$/.test(m))).toEqual([]);
});

test("settings mascot: it thinks with you when you begin, shrugs at Discard and nods at Save; the next page knows nothing of it", async ({ page }) => {
  await page.goto("/settings/trading?mock=nodes-ok");
  const limits = page.getByRole("region", { name: t("settings.form.limitsTitle") });
  const maxSwap = limits.getByLabel(t("settings.form.maxSwap"));
  await maxSwap.fill("2500");
  await expect(figure(page)).toHaveAttribute("data-mascot", "think");
  await limits.getByRole("button", { name: t("settings.form.discard") }).click();
  await expect(figure(page)).toHaveAttribute("data-mascot", "shrug");
  await maxSwap.fill("2500");
  await limits.getByRole("button", { name: t("settings.form.save") }).click();
  await expect(figure(page)).toHaveAttribute("data-mascot", "nod");

  await page
    .getByRole("navigation", { name: t("settings.nav.label") })
    .getByRole("link", { name: t("settings.shell.pages.deposits") })
    .click();
  await expect(page.getByRole("heading", { level: 1, name: t("settings.shell.pages.deposits") })).toBeVisible();
  await expect(figure(page)).toHaveAttribute("data-mascot", /^(resume|gaze)$/);
});

test("settings mascot: turning on live trading gets no applause", async ({ page }) => {
  await page.goto("/settings/trading?mock=nodes-ok");
  await expect(figure(page)).toBeVisible();
  await watch(page);
  // The switch itself is tested in trading-mode.spec.ts; here only what the figure makes of the server's yes.
  await page.getByRole("button", { name: t("settings.mode.enable") }).click();
  const dialog = page.getByRole("alertdialog");
  await dialog.getByRole("button", { name: t("settings.mode.goLive") }).click();
  await expect(page.locator("[data-sonner-toast]").filter({ hasText: t("settings.mode.liveOn") })).toBeVisible();
  expect((await moods(page)).filter((m) => /nod|glad|happy|think/.test(m))).toEqual([]);
});

test("settings mascot: a test message that arrived makes it glad, a setting the server refused sad", async ({ page, consoleGuard }) => {
  await page.goto("/settings/notifications?mock=tg-active");
  await page.getByRole("button", { name: t("settings.telegram.sendTest") }).click();
  await expect(figure(page)).toHaveAttribute("data-mascot", "glad");
  consoleGuard.allow(/503/);
  await page.goto("/settings/notifications?mock=tg-active,tg-save-fails");
  await page.getByRole("switch", { name: t("settings.telegram.evConfirmations") }).click();
  await expect(figure(page)).toHaveAttribute("data-mascot", "sad");
});

test("settings mascot: it does the page's mood, then follows the mouse, and goes back to its own when that rests", async ({ page }) => {
  await page.goto("/settings/connections?mock=nodes-ok");
  await expect(figure(page)).toHaveAttribute("data-mascot", "look");
  // One round of its own first, whatever the mouse does.
  await page.mouse.move(400, 500);
  await expect(figure(page)).toHaveAttribute("data-mascot", "look");
  await expect(async () => {
    await page.mouse.move(400 + Math.random() * 300, 600);
    await expect(figure(page)).toHaveAttribute("data-mascot", "gaze", { timeout: 200 });
  }).toPass();
  await expect(figure(page)).toHaveAttribute("data-mascot", "look");
  await figure(page).hover();
  await expect(figure(page)).toHaveAttribute("data-mascot", "perk");
  await figure(page).click();
  await expect(figure(page)).toHaveAttribute("data-mascot", "giggle");
});

test("settings mascot: scrolled out of sight, the mark in the bar answers for it", async ({ page }) => {
  await page.goto("/settings/trading?mock=nodes-ok");
  const history = page.locator("#history").getByRole("switch");
  await history.scrollIntoViewIfNeeded();
  await page.mouse.wheel(0, 3_000);
  await expect(figure(page)).not.toBeInViewport();
  await history.click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: t("settings.history.confirmLabel") })
    .click();
  await expect(mark(page)).toHaveAttribute("data-mascot", "shrug");
});

test("settings mascot: with reduced motion it doesn't follow, and still answers", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/settings/notifications?mock=tg-active");
  await expect(figure(page)).toHaveAttribute("data-mascot", "login");
  await page.waitForTimeout(300);
  await page.mouse.move(500, 500);
  await page.mouse.move(700, 600);
  await expect(figure(page)).toHaveAttribute("data-mascot", "login");
  await page.getByRole("switch", { name: t("settings.telegram.evConfirmations") }).click();
  await expect(figure(page)).toHaveAttribute("data-mascot", "nod");
});
