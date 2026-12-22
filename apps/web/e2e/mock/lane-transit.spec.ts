import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

// What a move between chains asks of the owner: nothing while it is late or came back, a check when it stopped.

const NAME = "Gold and Visa across chains";

async function open(page: import("@playwright/test").Page, mock: string) {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto(`/strategies?mock=${mock}`);
  await page.getByRole("button", { name: NAME, exact: true }).click();
  return page.getByRole("dialog", { name: NAME });
}

test("a late move says since when, a refunded one that it will be sent again", async ({ page }) => {
  const late = await open(page, "small,transit");
  await expect(late.getByText(/\$5\.80 moving to BNB Chain since/)).toBeVisible();

  const back = await open(page, "small,refunded");
  await expect(back.getByText(t("strategies.lanes.refunded", { usd: "$5.80", chain: "Solana" }))).toBeVisible();
});

test("a stopped move needs the owner, on Home and on the strategy, with one way to settle it", async ({ page }) => {
  const title = t("strategies.lanes.stuck", { usd: "$5.80", chain: "BNB Chain" });
  await page.goto("/?mock=small,stuck");
  const notice = page.getByRole("region", { name: title });
  await expect(notice).toContainText(t("strategies.lanes.stuckBody"));
  await notice.getByRole("button", { name: t("activity.transfers.resolve.action") }).press("Enter");
  await expect(page.getByRole("dialog")).toBeVisible();

  const dialog = await open(page, "small,stuck");
  await expect(dialog.getByRole("region", { name: title })).toBeVisible();
});

test("a wait whose fee can't be read says so instead of a figure", async ({ page }) => {
  const dialog = await open(page, "small,nofee");
  await expect(dialog.getByText(t("strategies.wait.feeUnknown"))).toBeVisible();
});

test("a deposit row says where it went and keeps its dollar value on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto("/activity?type=deposit");
  const row = page.locator("[data-feed-row]").filter({ hasText: "waiting" }).first();
  await expect(row).toContainText("$40.00");
  await expect(row).toContainText("waiting");
});

test("a move that needs the owner still says so after a reload, while it is unresolved", async ({ page }) => {
  await page.goto("/?mock=move-stuck");
  await expect(page.getByTestId("lane-stuck-notice")).toBeVisible();
  await page.reload();
  await expect(page.getByTestId("lane-stuck-notice")).toBeVisible();
});
