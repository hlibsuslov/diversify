import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

// ADR 0005: a strategy's first move between chains waits for the owner's one approval of its exact quote ("Needs you" on Home and
// on the strategy), and each strategy has its own switch for moves between chains.

const LANES = "Gold and Visa across chains";

test("Home: the first move waits for you; the proposal shows what, where, how much and on whose quote; approving clears it", async ({ page }) => {
  await page.goto("/?mock=proposal,live");
  const notice = page.getByRole("region", { name: t("strategies.laneProposal.notice") });
  await expect(notice).toBeVisible();
  await notice.getByRole("button", { name: t("strategies.laneProposal.review") }).click();
  const dialog = page.getByRole("dialog", { name: t("strategies.laneProposal.title") });
  await expect(dialog).toContainText(LANES);
  await expect(dialog).toContainText("40.00 USDT");
  await expect(dialog).toContainText("Ethereum");
  await expect(dialog).toContainText("≥ 39.82 USDT");
  await expect(dialog).toContainText("$0.06");
  await expect(dialog).toContainText(/Relay quote \d\d:\d\d UTC · valid \d+ min/);
  await dialog.getByRole("button", { name: t("strategies.laneProposal.approve") }).click();
  await expect(page.getByText(t("strategies.laneProposal.approved"))).toBeVisible();
  await expect(dialog).toHaveCount(0);
  await expect(notice).toHaveCount(0);
});

test("Not now leaves the money owed and clears the notice", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto("/?mock=proposal,live");
  // The pop-up offers "Review" too: this is the Home notice's.
  await page
    .getByRole("region", { name: t("strategies.laneProposal.notice") })
    .getByRole("button", { name: t("strategies.laneProposal.review") })
    .click();
  const dialog = page.getByRole("dialog", { name: t("strategies.laneProposal.title") });
  // The rows stack and nothing overflows on a phone.
  expect(await dialog.evaluate((node) => node.scrollWidth - node.clientWidth)).toBe(0);
  await dialog.getByRole("button", { name: t("strategies.laneProposal.notNow") }).click();
  await expect(page.getByText(t("strategies.laneProposal.declined"))).toBeVisible();
  await expect(page.getByRole("region", { name: t("strategies.laneProposal.notice") })).toHaveCount(0);
});

test("the strategy shows its proposal, and its own switch holds its moves", async ({ page }) => {
  await page.goto("/strategies?mock=proposal");
  await page.getByRole("button", { name: LANES, exact: true }).click();
  const strategy = page.getByRole("dialog", { name: LANES });
  await expect(strategy.getByRole("region", { name: t("strategies.laneProposal.notice") })).toBeVisible();

  await strategy.getByRole("tab", { name: t("strategies.dialog.tabSettings") }).click();
  const move = strategy.getByRole("radio", { name: t("strategies.send.move") });
  const own = strategy.getByRole("radio", { name: t("strategies.send.own") });
  await expect(move).toBeChecked();
  await own.click();
  await expect(page.getByText(t("strategies.laneSwitch.off"))).toBeVisible();
  await expect(own).toBeChecked();

  await strategy.getByRole("tab", { name: t("strategies.dialog.tabOverview") }).click();
  await expect(strategy.getByTestId("lane-moves")).toHaveText(t("strategies.laneMoves.strategyOff"));
});
