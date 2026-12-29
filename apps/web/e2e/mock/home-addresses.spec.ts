import type { Locator, Page } from "@playwright/test";
import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

// Home's deposit addresses: a strategy on several chains is one entry that opens to its addresses.

const LANES = "Gold and Visa across chains";

const block = (page: Page) => page.getByRole("region", { name: t("home.addresses.title") });
const entryOf = (page: Page, name: string) =>
  block(page)
    .getByRole("listitem")
    .filter({ has: page.getByText(name, { exact: true }) })
    .first();
const height = async (locator: Locator) => (await locator.boundingBox())!.height;
const overflow = (locator: Locator) => locator.evaluate((el) => el.scrollWidth - el.clientWidth);

test("a strategy on two chains is listed once, closed, and names the chain short of gas", async ({ page }) => {
  await page.goto("/?mock=small");
  await expect(block(page).getByText(LANES, { exact: true })).toHaveCount(1);
  const entry = entryOf(page, LANES);
  await expect(entry).toContainText(`${t("home.addresses.networks", { count: 2 }).split(" | ")[1]} · `);
  const mark = entry.locator("[data-slot=low-gas-mark]");
  await expect(mark).toContainText("BNB Chain");
  await expect(mark).toContainText(t("home.addresses.lowGasOn", { chain: "BNB Chain", symbol: "BNB" }));
  await expect(entry.getByRole("button", { name: t("home.deposit.copy", { chain: "Solana" }) })).toBeHidden();
});

test("opened by keyboard, one address shared by two chains is listed once with both gas figures", async ({ page }) => {
  await page.goto("/");
  const entry = entryOf(page, LANES);
  await entry.locator("summary").focus();
  await page.keyboard.press("Enter");
  const addresses = entry.getByRole("listitem");
  await expect(addresses).toHaveCount(2);
  const shared = addresses.filter({ hasText: "Ethereum + BNB Chain" });
  await expect(shared.getByRole("button", { name: t("home.deposit.copy", { chain: "Ethereum" }) })).toBeVisible();
  await expect(shared.locator("[data-slot=gas-line]")).toHaveCount(2);
  await expect(addresses.filter({ hasText: "Solana" }).locator("[data-slot=gas-line]")).toHaveCount(1);
});

test("gas and the whole address are told in tooltips reached by keyboard", async ({ page }) => {
  await page.goto("/");
  const entry = entryOf(page, "Daily BNB DeFi");
  const gas = entry.locator("[data-slot=gas-line]");
  await expect(gas).toContainText("12");
  await entry.getByRole("button", { name: t("home.deposit.copy", { chain: "BNB Smart Chain" }) }).focus();
  await page.keyboard.press("Tab");
  await expect(gas).toBeFocused();
  const tip = page.getByRole("tooltip");
  await expect(tip).toContainText(t("home.addresses.gasBalance"));
  await expect(tip).toContainText("0.004 BNB");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Shift+Tab");
  await expect(entry.getByRole("button", { name: t("home.addresses.showQr", { name: "Daily BNB DeFi" }) })).toBeFocused();
  // Named, because the tooltip just left may still be fading out.
  await expect(page.getByRole("tooltip", { name: /^0x[0-9a-fA-F]{40}$/ })).toBeVisible();
});

test("copying takes the whole address and moves nothing", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/");
  // A place is read in two steps: until the page has its data, a block above may come in between them.
  await page.locator("#boot").waitFor({ state: "detached" });
  const entry = entryOf(page, "Daily BNB DeFi");
  const copy = entry.getByRole("button", { name: t("home.deposit.copy", { chain: "BNB Smart Chain" }) });
  // Read inside the entry, to the pixel.
  const place = async (button: Locator) => {
    const [box, around] = [await button.boundingBox(), await entry.boundingBox()];
    return [box!.x - around!.x, box!.y - around!.y, box!.width, box!.height, around!.height].map(Math.round);
  };
  const before = await place(copy);
  await copy.click();
  expect(await place(entry.getByRole("button", { name: t("common.copied") }))).toEqual(before);
  expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/^0x[0-9a-fA-F]{40}$/);
});

test("closed entries are one height, and an open address stays compact", async ({ page }) => {
  await page.goto("/");
  await expect(block(page).locator("[data-slot=gas-line]").first()).toBeAttached();
  const rows = block(page).locator("ul").first().locator(":scope > li");
  for (const row of await rows.all()) {
    const h = await height(row);
    expect(h).toBeGreaterThanOrEqual(72);
    expect(h).toBeLessThanOrEqual(82);
  }
  const entry = entryOf(page, LANES);
  await entry.locator("summary").click();
  for (const item of await entry.getByRole("listitem").all()) await expect.poll(() => height(item)).toBeLessThanOrEqual(62);
});

test.describe("on a 360 px touch screen", () => {
  test.use({ viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true });

  test("nothing overflows, open or closed, and a tap opens the gas tooltip", async ({ page }) => {
    await page.goto("/?mock=small");
    const entry = entryOf(page, LANES);
    await expect(entry.locator("[data-slot=low-gas-mark]")).toBeVisible();
    expect(await overflow(block(page))).toBe(0);
    await entry.locator("summary").tap();
    await expect(entry.getByRole("button", { name: t("home.deposit.copy", { chain: "BNB Smart Chain" }) })).toBeVisible();
    await expect.poll(() => overflow(block(page))).toBe(0);
    await entry.locator("[data-slot=gas-line]").filter({ hasText: "BNB" }).tap();
    await expect(page.getByRole("tooltip")).toContainText(t("home.addresses.lowGas", { symbol: "BNB" }));
  });
});

test("creating a strategy from an idle address keeps the chosen wallet", async ({ page }) => {
  await page.goto("/");
  await expect(entryOf(page, "Spare address").getByRole("link", { name: t("home.addresses.createStrategy") })).toHaveAttribute(
    "href",
    "/strategies?new=1&wallet=w_eth_spare",
  );
});

for (const width of [360, 1440]) {
  test(`basket weights on Home at ${width}px keep the switch and strategy link independent`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/");
    const row = page
      .getByRole("region", { name: t("nav.strategies") })
      .getByRole("listitem")
      .filter({ hasText: LANES });
    const preview = row.getByRole("button", { name: t("home.brief.composition", { name: LANES }) });
    await expect(row.getByRole("switch")).toBeChecked();
    await preview.click();
    const popover = page.getByRole("dialog", { name: t("home.brief.composition", { name: LANES }) });
    await expect(popover).toContainText("%");
    expect(await overflow(popover)).toBeLessThanOrEqual(1);
    await page.keyboard.press("Escape");
    await expect(preview).toBeFocused();
    await expect(row.getByRole("switch")).toBeChecked();
    await expect(row.getByRole("link", { name: LANES })).toHaveAttribute("href", /^\/strategies\?edit=.+/);
  });
}
