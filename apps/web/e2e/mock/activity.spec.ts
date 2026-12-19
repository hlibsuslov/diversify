import type { Page } from "@playwright/test";
import { expect, test } from "../support/fixtures.ts";
import { t, tPattern, tPlural } from "../support/i18n.ts";

// Activity › Operations on the dev mock: rows name who money went to (the address book's label and mark), entries sit under
// day headers, and an entry opens in place under its row from the keyboard, with focus staying on the row.

const COLD = "Cold storage (Ledger)"; // address-book entry with a snowflake glyph
const EXCHANGE = "Exchange deposit"; // address-book entry without an icon: its first letter

const rowButton = (page: Page, name: string) => page.locator("[data-feed-row] > div > button").filter({ hasText: name }).first();

test("a send names its destination from the address book and shows the destination's own mark", async ({ page }) => {
  await page.goto("/activity?type=forward");
  const sent = rowButton(page, t("activity.row.sentTo", { dest: COLD }));
  await expect(sent).toBeVisible();
  await expect(sent.locator("[data-slot=destination-avatar]")).toHaveAttribute("data-icon-kind", "glyph");

  await page.goto("/activity?type=withdraw");
  const withdrawn = rowButton(page, t("activity.row.withdrewTo", { dest: EXCHANGE }));
  await expect(withdrawn).toBeVisible();
  await expect(withdrawn.locator("[data-slot=destination-avatar]")).toHaveAttribute("data-icon-kind", "monogram");
  await expect(withdrawn).toContainText(`${t("activity.row.from")} Main deposits`);
  // An address nobody saved stays an address, shortened, never a made-up name.
  await expect(rowButton(page, t("activity.row.withdrewTo", { dest: "0x3c4b…e2f3" }))).toBeVisible();
});

test("entries sit under day headers, newest day first, with the count of what the filters keep", async ({ page }) => {
  await page.goto("/activity");
  const days = page.getByRole("main").getByRole("heading", { level: 2 });
  await expect(days.first()).toHaveText(t("activity.today"));
  await expect(page.getByText(/^\d+ operations$/)).toBeVisible();
  // Older entries get a header of their own further down (past "Show more" once today fills the first page).
  const more = page.getByRole("button", { name: t("activity.showMore") });
  await expect
    .poll(async () => {
      if ((await days.count()) < 2 && (await more.isVisible())) await more.click();
      return await days.count();
    })
    .toBeGreaterThan(1);
  const second = await days.nth(1).textContent();
  expect(second).not.toBe(t("activity.today"));

  await page.getByRole("combobox", { name: t("activity.type") }).click();
  await page.getByRole("option", { name: t("activity.typeWithdraw") }).click();
  await expect(page).toHaveURL(/type=withdraw/);
  await expect(page.getByText(tPlural("activity.count", 2))).toBeVisible();
  await page.getByRole("button", { name: t("filterBar.reset") }).click();
  await expect(page).not.toHaveURL(/type=/);
});

test("details open in place under the row from the keyboard, and close again with focus staying on the row", async ({ page }) => {
  await page.goto("/activity?type=withdraw");
  const title = t("activity.row.withdrewTo", { dest: EXCHANGE });
  const row = rowButton(page, title);
  await expect(row).toHaveAttribute("aria-expanded", "false");
  await row.focus();
  await page.keyboard.press("Enter");

  await expect(row).toHaveAttribute("aria-expanded", "true");
  await expect(row).toBeFocused();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const panel = page.getByRole("region", { name: title });
  await expect(panel).toBeVisible();
  // The details sit right under the row, indented to its text, not under its mark.
  const rowBox = (await row.boundingBox())!;
  const panelBox = (await panel.locator("> div > div").boundingBox())!;
  expect(Math.abs(panelBox.y - (rowBox.y + rowBox.height))).toBeLessThanOrEqual(2);
  expect(panelBox.x).toBeGreaterThan(rowBox.x + 40);
  await expect(panel.getByText(t("activity.details.from"), { exact: true })).toBeVisible();
  await expect(panel.getByText(t("activity.details.to"), { exact: true })).toBeVisible();
  await expect(panel.locator("[data-slot=destination-avatar]").first()).toBeVisible();
  await expect(panel.getByText(t("status.execution.confirmed"))).toBeVisible();
  // The transaction hash is behind the technical details, closed at first.
  const technical = panel.getByText(t("activity.details.technical"));
  const tx = panel.getByRole("link", { name: new RegExp(t("explorer.openTx")) });
  await expect(tx).toBeHidden();
  await technical.click();
  await expect(tx).toBeVisible();
  await expect(panel.getByRole("button", { name: t("explorer.copyTx") })).toHaveCount(0);

  await row.focus();
  await page.keyboard.press("Space");
  await expect(row).toHaveAttribute("aria-expanded", "false");
  await expect(panel).toBeHidden();
  await expect(row).toBeFocused();
});

test("one entry is open at a time, and opening a row below an open one keeps the clicked row in place", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/activity");
  const rows = page.locator("[data-feed-row] > div > button");
  const first = rows.nth(0);
  const third = rows.nth(2);
  await first.click();
  await expect(page.locator("[data-slot=activity-details]")).toHaveCount(1);
  await expect(first).toHaveAttribute("aria-expanded", "true");
  // Let the first entry finish loading its steps, so its height is settled before measuring.
  await expect(page.locator("[data-slot=activity-details] [role=status]")).toHaveCount(0);

  // Below the open entry: bring it into view first, so the click itself does not scroll.
  await third.scrollIntoViewIfNeeded();
  const before = (await third.boundingBox())!.y;
  await third.click();
  await expect(first).toHaveAttribute("aria-expanded", "false");
  await expect(third).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator("[data-slot=activity-details]")).toHaveCount(1);
  const after = (await third.boundingBox())!.y;
  expect(Math.abs(after - before), "the clicked row does not jump").toBeLessThanOrEqual(2);
});

test("a batch opens with one control into one line per asset, then the path the money took", async ({ page }) => {
  await page.goto("/activity");
  const batch = page.locator("[data-feed-row^=batch]").first();
  // One control per row: the line itself.
  await expect(batch.getByRole("button")).toHaveCount(1);
  const row = batch.locator("> div > button");
  await row.click();
  await expect(row).toHaveAttribute("aria-expanded", "true");
  const panel = batch.getByRole("region");
  const assets = panel.getByRole("list", { name: t("activity.row.assets") });
  await expect(assets.getByRole("listitem")).toHaveCount(3);
  const steps = panel.getByRole("heading", { name: t("activity.details.steps") });
  await expect(steps).toBeVisible();
  // The lines per asset come first, the details below them.
  expect((await assets.boundingBox())!.y).toBeLessThan((await steps.boundingBox())!.y);
  await expect(panel.getByRole("heading", { name: t("activity.trace.funded") })).toBeVisible();
  await expect(panel).toContainText(COLD);
  await row.click();
  await expect(panel).toBeHidden();
});

test("delivery statuses are centered next to the action menu and share one column", async ({ page }) => {
  await page.goto("/activity");
  const batch = page.locator('[data-feed-row="batch-batch_act_sending"]');
  await batch.locator("> div > button").click();
  const delivery = batch.getByRole("heading", { name: t("activity.trace.deliveryTitle"), exact: true }).locator("..");
  const actionControl = page.getByRole("button", { name: t("activity.actionsFor") });
  const action = delivery.getByRole("button", { name: t("activity.actionsFor") });
  const activeRow = delivery.getByRole("listitem").filter({ has: actionControl });
  const activeStatus = activeRow.getByText(t("activity.trace.delivery.in_transit"), { exact: true });
  const otherStatus = delivery.getByRole("listitem").filter({ hasNot: actionControl }).getByText(t("activity.trace.delivery.in_transit"), { exact: true });
  await expect(activeStatus).toBeVisible();
  await expect(otherStatus).toBeVisible();

  for (const width of [1440, 360]) {
    await page.setViewportSize({ width, height: 900 });
    const [a, b, c] = await Promise.all([activeStatus.boundingBox(), action.boundingBox(), otherStatus.boundingBox()]);
    if (!a || !b || !c) throw new Error("Delivery controls are not laid out");
    expect(Math.abs(a.y + a.height / 2 - (b.y + b.height / 2))).toBeLessThanOrEqual(1);
    expect(Math.abs(a.x + a.width - (c.x + c.width))).toBeLessThanOrEqual(1);
  }
});

test("a running batch shows bought vs left, how long it runs and what it waits for; a finished one does not", async ({ page }) => {
  await page.goto("/activity");
  const running = page.locator('[data-feed-row="batch-batch_act_running"]').getByTestId("batch-progress");
  await expect(running).toContainText(t("activity.progress.bought", { bought: 2, total: 4 }));
  await expect(running).toContainText(t("activity.progress.wait.confirming", { symbol: "WIF" }));
  await expect(running.getByRole("progressbar", { name: t("activity.progress.label") })).toBeVisible();
  // A stock buy waits for the US session: the line says so and when.
  const market = page.locator('[data-feed-row="batch-batch_act_market"]').getByTestId("batch-progress");
  await expect(market).toContainText(t("activity.progress.bought", { bought: 1, total: 3 }));
  await expect(market).toContainText(/waits for the US market, in \dh/);
  await expect(page.locator('[data-feed-row="batch-batch_act_delivered"]').getByTestId("batch-progress")).toHaveCount(0);
});

test("a batch's details fold where the time of its buys went: the median per step, the DEX pacing as a part of the quote", async ({ page }) => {
  await page.goto("/activity");
  const batch = page.locator('[data-feed-row="batch-batch_act_wallet"]');
  await batch.locator("> div > button").click();
  const summary = batch.getByText(tPattern("activity.trace.timing.summary"));
  await expect(summary).toBeVisible();
  await expect(batch.getByText(t("activity.trace.timing.measured", { count: 3 }))).toBeVisible();
  const timing = batch.getByTestId("batch-timing");
  await expect(timing).toBeHidden();
  await summary.click();
  await expect(timing).toContainText(t("activity.trace.timing.quote"));
  await expect(timing).toContainText(t("activity.trace.timing.pacing"));
  // A step under a tenth of a second (signing) says nothing about where the time goes: left out.
  await expect(timing).not.toContainText(t("activity.trace.timing.sign"));
});
