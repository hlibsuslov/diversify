import type { Page } from "@playwright/test";
import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

// The figure that lives on a page (components/common/page-mascot.tsx): one, in a fixed spot of the head.
const mascot = (page: Page) => page.getByRole("main").locator("[data-mascot]");
const mark = (page: Page) => page.getByRole("link", { name: t("shell.homeLabel") }).locator("[data-mascot]");
const doing = (page: Page, mood: string | RegExp) => expect(mascot(page)).toHaveAttribute("data-mascot", mood, { timeout: 25_000 });
/** What it passes the time with. */
const IDLE = /^(rest|vibe.*)$/;

test("portfolio: it counts once, then stands still while you read the figures", async ({ page }) => {
  await page.goto("/portfolio");
  await doing(page, "count");
  await doing(page, "rest");
  await page.getByRole("radio", { name: t("portfolio.ranges.30"), exact: true }).click();
  await page.getByRole("img", { name: t("portfolio.valueChart") }).hover();
  await page.waitForTimeout(6_000);
  await expect(mascot(page)).toHaveAttribute("data-mascot", "rest");
});

test("portfolio: with the amounts hidden it doesn't look either, and counts again when they are back", async ({ page }) => {
  await page.goto("/portfolio");
  await doing(page, "count");
  await page.keyboard.press("Control+Shift+H");
  await doing(page, "shy");
  await page.getByRole("radio", { name: t("portfolio.ranges.30"), exact: true }).click();
  await doing(page, "shy");
  await page.keyboard.press("Control+Shift+H");
  await doing(page, "count");
});

test("strategies: it juggles several, and answers to one switched off and on once the server has done it", async ({ page }) => {
  await page.goto("/strategies");
  await doing(page, "juggle");
  const first = page.getByRole("main").getByRole("switch").first();
  await first.click();
  await doing(page, "shrug");
  await expect(first).not.toBeChecked();
  await first.click();
  await doing(page, "nod");
});

test("strategies: one figure stays in its place while the tabs change", async ({ page }) => {
  test.slow();
  await page.goto("/strategies");
  await doing(page, "juggle");
  const spot = await mascot(page).boundingBox();
  const nav = page.getByRole("navigation", { name: t("strategies.nav.label") });
  await nav.getByRole("link", { name: t("strategies.nav.baskets") }).click();
  await doing(page, "sign");
  expect(await mascot(page).boundingBox()).toEqual(spot);
  await nav.getByRole("link", { name: t("strategies.nav.tokens") }).click();
  await doing(page, "look");
  expect(await mascot(page).boundingBox()).toEqual(spot);
  await doing(page, IDLE);

  // Nothing found: it looks from where it is, the message has no figure of its own.
  await page.getByRole("searchbox").first().fill("zzzz");
  await doing(page, "look");
  await expect(page.getByText(t("tokens.page.noMatch"))).toBeVisible();
  await expect(mascot(page)).toHaveCount(1);
});

test("strategies: while buying is stopped nothing is juggled", async ({ page }) => {
  await page.goto("/strategies?mock=kill");
  await doing(page, "wait");
});

test("activity: it reads, then feels what came; another filter has it look", async ({ page }) => {
  test.slow();
  await page.goto("/activity");
  await doing(page, "read");
  await doing(page, IDLE);
  await page.evaluate(async () => {
    const { items } = (await (await fetch("/api/executions?limit=500")).json()) as { items: { kind: string }[] };
    const sent = items.find((e) => e.kind === "withdraw");
    const error = "On-chain failure (transfer): execution reverted";
    const execution = { ...sent, id: "x_refused", status: "failed", fundsStatus: "UNVERIFIED", error, dvfCode: "DVF-TX-006" };
    (window as unknown as { __mockEmit: (event: object) => void }).__mockEmit({ type: "execution", execution });
  });
  // The mark says it at once; this one has to read it first.
  await expect(mark(page)).toHaveAttribute("data-mascot", "sad");
  await doing(page, "read");
  await doing(page, "sad");
  await doing(page, IDLE);

  await page.getByRole("combobox", { name: t("activity.type") }).click();
  await page.getByRole("option", { name: t("activity.typeDeposit") }).click();
  await doing(page, "look");
});

test("activity: it stays in its place at the switch while the views change and a batch is opened", async ({ page }) => {
  await page.goto("/activity");
  await doing(page, "read");
  const spot = await mascot(page).boundingBox();
  const views = page.getByRole("navigation", { name: t("activity.view") });
  await views.getByRole("link", { name: t("activity.systemLog") }).click();
  expect(await mascot(page).boundingBox()).toEqual(spot);
  await page.goto("/activity?open=batch_act_running");
  await expect(page.locator('[data-feed-row="batch-batch_act_running"] [data-mascot]')).toHaveCount(1);
  await expect(mascot(page)).toHaveCount(2);
});
