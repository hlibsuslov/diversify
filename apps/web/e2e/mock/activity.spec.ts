import type { Page } from "@playwright/test";
import { expect, test } from "../support/fixtures.ts";
import { t, tPlural } from "../support/i18n.ts";

// Activity › Operations on the dev mock: rows name who money went to (the address book's label and mark), entries sit under
// day headers, and the details panel opens and closes from the keyboard, giving focus back to the row.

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
  // Older entries get a header of their own further down.
  await expect.poll(async () => await days.count()).toBeGreaterThan(1);
  const second = await days.nth(1).textContent();
  expect(second).not.toBe(t("activity.today"));

  await page.getByRole("combobox", { name: t("activity.type") }).click();
  await page.getByRole("option", { name: t("activity.typeWithdraw") }).click();
  await expect(page).toHaveURL(/type=withdraw/);
  await expect(page.getByText(tPlural("activity.count", 2))).toBeVisible();
  await page.getByRole("button", { name: t("filterBar.reset") }).click();
  await expect(page).not.toHaveURL(/type=/);
});

test("details open from the keyboard as a side panel, close with Escape and give focus back to the row", async ({ page }) => {
  await page.goto("/activity?type=withdraw");
  const title = t("activity.row.withdrewTo", { dest: EXCHANGE });
  const row = rowButton(page, title);
  await row.focus();
  await page.keyboard.press("Enter");

  const panel = page.getByRole("dialog", { name: title });
  await expect(panel).toBeVisible();
  await expect(panel.getByText(t("activity.details.from"), { exact: true })).toBeVisible();
  await expect(panel.getByText(t("activity.details.to"), { exact: true })).toBeVisible();
  await expect(panel.locator("[data-slot=destination-avatar]").first()).toBeVisible();
  await expect(panel.getByText(t("status.execution.confirmed"))).toBeVisible();
  // The transaction hash is behind the technical details, closed at first.
  const technical = panel.getByText(t("activity.details.technical"));
  await expect(panel.getByRole("button", { name: t("explorer.copyTx") })).toBeHidden();
  await technical.click();
  await expect(panel.getByRole("button", { name: t("explorer.copyTx") })).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expect(row).toBeFocused();
});

test("a batch opens into one line per asset, and its details show the path the money took", async ({ page }) => {
  await page.goto("/activity");
  const batch = page.locator("[data-feed-row^=batch]").first();
  const expand = batch.getByRole("button", { expanded: false });
  await expand.click();
  const assets = batch.getByRole("list", { name: t("activity.row.assets") });
  await expect(assets.getByRole("listitem")).toHaveCount(3);
  await batch.getByRole("button", { expanded: true }).click();
  await expect(assets).toBeHidden();

  await batch.locator("> div > button").click();
  const panel = page.getByRole("dialog");
  await expect(panel.getByRole("heading", { name: t("activity.details.steps") })).toBeVisible();
  await expect(panel.getByRole("heading", { name: t("activity.trace.funded") })).toBeVisible();
  await expect(panel).toContainText(COLD);
  await panel.getByRole("button", { name: t("common.close") }).click();
  await expect(panel).toBeHidden();
});
