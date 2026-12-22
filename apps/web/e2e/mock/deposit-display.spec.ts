import type { Locator, Page } from "@playwright/test";
import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

// Issue #60: a new deposit shows what it became. Each seeded deposit of the dev mock (mock-data.ts, NEW_DEPOSITS) is one case:
// a plain strategy with a paused one on the same wallet, a strategy with lanes, a deposit on another lane's chain, dust, a transfer
// under way. Each opens in Activity and lists its parts under "Where it went".

const LANES = "Gold and Visa across chains";

async function openDeposit(page: Page, id: string): Promise<Locator> {
  await page.goto("/activity?type=deposit");
  const row = page.locator(`[data-feed-row="deposit-${id}"]`);
  await row.locator("> div > button").click();
  const split = row.getByRole("region", { name: t("activity.split.title") });
  await expect(split).toBeVisible();
  return split;
}

/** One line of a deposit: what happened and its amount, with the chain under it. */
const part = (split: Locator, chain: string, status: string) => split.getByRole("listitem").filter({ hasText: chain }).filter({ hasText: status }).last();
const held = (chain: string) => t("activity.split.held", { chain });

test("a plain strategy: its share waits for the scheduled buy, with when; a paused strategy on the wallet takes it when turned on", async ({ page }) => {
  const split = await openDeposit(page, "d_new_plain");
  const weekly = split.getByRole("listitem").filter({ hasText: "Weekly rotation from ETH and USDC" }).first();
  await expect(weekly).toContainText("$10.00");
  await expect(weekly).toContainText(t("activity.split.scheduled"));
  await expect(weekly).toContainText(t("activity.split.nextAt", { at: "" }).trim());
  const paused = split.getByRole("listitem").filter({ hasText: "Forward blue chips to cold storage" });
  await expect(paused).toContainText("$4.00");
  await expect(paused).toContainText(t("activity.split.paused"));
});

test("a strategy with lanes: the landing lane's share, the cash kept there, each other lane's share held for transfer with why", async ({ page }) => {
  const split = await openDeposit(page, "d_new_lanes");
  // One strategy: no name repeated over its parts.
  await expect(split).not.toContainText(LANES);
  await expect(part(split, "Ethereum", t("activity.split.scheduled"))).toContainText("$5.50");
  await expect(part(split, "Ethereum", t("activity.split.scheduled"))).toContainText("pot $24.60 is under the $25 batch");
  await expect(part(split, "Ethereum", t("activity.split.cash"))).toContainText("$0.50");
  await expect(part(split, "Solana", held("Solana"))).toContainText("$3.00");
  await expect(part(split, "Solana", held("Solana"))).toContainText(t("strategies.lanes.waitingBelow", { have: "$40.00", need: "$50.00" }));
  await expect(part(split, "Solana", held("Solana")).getByRole("progressbar")).toBeVisible();
  await expect(part(split, "BNB Chain", held("BNB Chain"))).toContainText("$1.00");
});

test("a deposit on another lane's chain: that lane buys its share there, the strategy's own chain's share is held for it", async ({ page }) => {
  const split = await openDeposit(page, "d_new_lane_sol");
  await expect(part(split, "Solana", t("activity.split.scheduled"))).toContainText("$1.50");
  await expect(part(split, "Solana", t("activity.split.cash"))).toContainText("$0.25");
  await expect(part(split, "Ethereum", held("Ethereum"))).toContainText("$2.75");
  await expect(part(split, "BNB Chain", held("BNB Chain"))).toContainText("$0.50");
});

test("a deposit below the strategy's minimum is set aside whole, said once", async ({ page }) => {
  const split = await openDeposit(page, "d_new_dust");
  const line = split.getByText(t("activity.split.ignored", { min: "$5.00" }), { exact: true });
  await expect(line).toHaveCount(1);
  await expect(split).toContainText("$0.30");
  await expect(split.getByText(held("Solana"))).toHaveCount(0);
});

test("a share being moved is in transit; one that got there has arrived; the bought share says so, and what a failed buy gave back", async ({ page }) => {
  const split = await openDeposit(page, "d_lane_transit");
  await expect(part(split, "Ethereum", t("activity.split.bought"))).toContainText("$60.00");
  await expect(part(split, "Ethereum", t("activity.split.returned"))).toContainText("$6.00");
  await expect(part(split, "Solana", t("activity.split.in_transit"))).toContainText("$36.00");
  await expect(part(split, "BNB Chain", t("activity.split.arrived"))).toContainText("$12.00");

  await page.setViewportSize({ width: 360, height: 740 });
  await expect.poll(() => split.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
});

test("pot by chain: the cash kept on a lane and the money in transit to one are shown; money within the limit says when it moves", async ({ page }) => {
  await page.goto("/strategies");
  await page.getByRole("button", { name: LANES, exact: true }).click();
  const lanes = page.getByRole("dialog", { name: LANES }).getByRole("region", { name: t("strategies.lanes.title") });
  const lane = (chain: string) => lanes.getByRole("listitem").filter({ has: page.getByText(chain, { exact: true }) });
  await expect(lane("Ethereum")).toContainText(t("strategies.lanes.cash", { usd: "$1.20" }));
  await expect(lane("Solana")).toContainText(t("strategies.lanes.inTransit", { usd: "$120.00" }));
  await expect(lane("BNB Chain")).toContainText("Moves when the lane's pot reaches $25.00");
});

test("a test deposit on a lane's wallet that is not the strategy's first names the strategy, which takes it", async ({ page }) => {
  await page.goto("/settings/advanced");
  await page.getByRole("button", { name: t("activity.sim.trigger") }).click();
  const dialog = page.getByRole("dialog", { name: t("activity.sim.title") });
  await dialog.getByRole("combobox", { name: t("strategies.source.wallet") }).click();
  // The three lane wallets share the strategy's label, in the order Ethereum, BNB Smart Chain, Solana: the last is the Solana one.
  await page.getByRole("option", { name: LANES }).last().click();
  await expect(dialog.getByTestId("sim-strategies")).toHaveText(t("activity.sim.strategies", { names: LANES }));
});
