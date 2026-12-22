import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

// Home's deposit addresses: a strategy on several chains is one entry that opens to its addresses.

const LANES = "Gold and Visa across chains";

test("a strategy on two chains is listed once, with both addresses inside, at 360 px", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto("/?mock=small");
  const section = page.getByRole("region", { name: t("home.addresses.title") });
  await expect(section.getByText(LANES, { exact: true })).toHaveCount(1);
  const entry = section.getByRole("listitem").filter({ has: page.getByText(LANES, { exact: true }) });
  await expect(entry).toContainText("Solana · BNB Chain");
  // The chain without its fee coin is told without opening anything.
  await expect(entry.getByText(t("home.addresses.lowGasOn", { chain: "BNB Chain", symbol: "BNB" }))).toBeVisible();
  const copy = entry.getByRole("button", { name: t("home.deposit.copy", { chain: "Solana" }) });
  await expect(copy).toBeHidden();
  await entry.locator("summary").focus();
  await page.keyboard.press("Enter");
  await expect(copy).toBeVisible();
  await expect(entry.getByRole("button", { name: t("home.deposit.copy", { chain: "BNB Smart Chain" }) })).toBeVisible();
  await expect.poll(() => section.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
});
