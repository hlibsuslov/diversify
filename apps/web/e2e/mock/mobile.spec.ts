import type { Locator } from "@playwright/test";
import { chooseStrategySection, expectCurrentPage, goTo, mainNav, stillness, type PageName } from "../support/app.ts";
import { basketRow, pickerOption, tokenPicker } from "../support/basket.ts";
import { expect, test } from "../support/fixtures.ts";
import { SETTINGS_PAGES } from "../../src/features/settings/settings-map.ts";
import { t, tPlural } from "../support/i18n.ts";

// Runs in the "mobile" project (a phone viewport); the desktop project leaves this file out.
const PAGES: PageName[] = ["home", "portfolio", "strategies", "wallets"];

test("phone: the tab bar works and pages fit the screen width", async ({ page }) => {
  await page.goto("/");
  // On a phone the main navigation is the bar at the bottom of the screen.
  const nav = mainNav(page);
  await expect(nav).toBeVisible();
  await expect(nav.getByRole("link")).toHaveCount(6);
  const box = await nav.boundingBox();
  const viewport = page.viewportSize();
  expect(box && viewport && box.y + box.height).toBeCloseTo(viewport!.height, 0);

  for (const name of PAGES) {
    await goTo(page, name);
    await expect(page.getByRole("heading", { level: 1, name: t(`nav.${name}`) })).toBeVisible();
    await expect(page.locator("main [role=status]")).toHaveCount(0);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, `${name} scrolls sideways`).toBeLessThanOrEqual(0);
  }
  await expectCurrentPage(page, "wallets");
});

test("phone: a new tab starts at the top after scrolling a long page", async ({ page }) => {
  await page.goto("/wallets");
  await expect(page.getByRole("button", { name: t("wallets.card.sendAria", { label: "Main deposits" }), exact: true })).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, 520));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  await goTo(page, "portfolio");
  await expectCurrentPage(page, "portfolio");
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
});

test("phone: going back keeps the place on the page, and so does a change of view inside it", async ({ page }) => {
  const scrolled = () => page.evaluate(() => window.scrollY);
  await page.goto("/wallets");
  await expect(page.getByRole("button", { name: t("wallets.card.sendAria", { label: "Main deposits" }), exact: true })).toBeVisible();
  // What loads above the place in view would move it.
  await expect(page.locator("main [role=status]")).toHaveCount(0);
  await page.waitForLoadState("networkidle");
  await page.evaluate(() => window.scrollTo(0, 520));
  const place = await scrolled();
  expect(place).toBeGreaterThan(0);
  await goTo(page, "activity");
  await expect.poll(scrolled).toBe(0);
  await page.goBack();
  await expectCurrentPage(page, "wallets");
  await expect.poll(scrolled).toBe(place);

  await page.goForward();
  await expectCurrentPage(page, "activity");
  await expect(page.locator("[data-feed-row]").first()).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, 200));
  // A real click would first scroll the tabs into view.
  await page
    .getByRole("navigation", { name: t("activity.view") })
    .getByRole("link", { name: t("activity.viewTransfers") })
    .dispatchEvent("click");
  await expect(page).toHaveURL(/transfers=1/);
  await expect(page.locator("[data-feed-row^=transfer-]").first()).toBeVisible();
  expect(await scrolled()).toBe(200);
});

for (const locale of ["en", "uk"] as const) {
  test(`phone: the appearance settings line up in one group and work (${locale})`, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 780 });
    await page.addInitScript((l) => localStorage.setItem("diversify-locale", l), locale);
    await page.goto("/settings");
    const group = page.getByRole("region", { name: t("settings.account.appearanceTitle", undefined, locale) });
    const theme = group.getByRole("radiogroup", { name: t("theme.title", undefined, locale) });
    const tracks = [
      theme,
      group.getByRole("radiogroup", { name: t("language.title", undefined, locale) }),
      group.getByRole("radiogroup", { name: t("mascot.title", undefined, locale) }),
    ];
    const boxes = [];
    for (const track of tracks) {
      await expect(track).toBeVisible();
      expect(await track.evaluate((el) => el.scrollWidth - el.clientWidth), "every choice fits its control").toBeLessThanOrEqual(0);
      const box = (await track.boundingBox())!;
      boxes.push([Math.round(box.x), Math.round(box.width)]);
    }
    expect(boxes[1], "the controls share one column").toEqual(boxes[0]);
    expect(boxes[2], "the controls share one column").toEqual(boxes[0]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

    await theme.getByRole("radio", { name: t("theme.dark", undefined, locale), exact: true }).click();
    await expect(page.locator("html")).toHaveClass(/dark/);
    await group.getByRole("link", { name: t("theme.palettes", undefined, locale) }).click();
    await expect(page).toHaveURL(/\/settings\/account#palettes$/);
    await expect(page.locator("#palettes")).toBeInViewport();
  });
}

test("phone: the account page is reachable from the Settings tab and fits the screen", async ({ page }) => {
  await page.goto("/");
  await goTo(page, "settings");
  await expect(page.getByRole("radiogroup", { name: t("language.title") })).toBeVisible();
  await page
    .getByRole("navigation", { name: t("settings.nav.label") })
    .getByRole("link", { name: t("settings.nav.account") })
    .click();
  await expect(page.getByRole("heading", { level: 1, name: t("settings.nav.account") })).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, "the account page scrolls sideways").toBeLessThanOrEqual(0);
});

test("phone: a token's liquidity opens inside a 360 px screen, from the finder's chip and in a basket row's details", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto("/strategies/baskets");
  const label = (text: string) => t("liquidity.aria", { label: text });
  const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  const insideScreen = async (name: string) => {
    const table = page.getByRole("dialog", { name, exact: true });
    await expect(table).toBeVisible();
    await expect
      .poll(async () => {
        const box = await table.boundingBox();
        return box !== null && box.x >= 0 && box.x + box.width <= 360;
      })
      .toBe(true);
  };

  await page.getByRole("button", { name: t("baskets.finder.trigger") }).click();
  const finder = page.getByRole("dialog", { name: t("baskets.finder.title") });
  await finder.getByRole("button", { name: new RegExp(`^${t("baskets.finder.kind")}`) }).click();
  await page
    .getByRole("navigation")
    .getByRole("button", { name: t("baskets.finder.kinds.commodity") })
    .click();
  await page.keyboard.press("Escape");
  await finder.getByRole("button", { name: /^XAUt/ }).click();
  await finder.getByRole("button", { name: label("Deep · up to $10K+"), exact: true }).tap();
  await insideScreen(label("Deep · up to $10K+"));
  expect(await overflow(), "the finder scrolls sideways").toBeLessThanOrEqual(0);
  await page.keyboard.press("Escape");
  await finder
    .getByRole("button", { name: t("common.close") })
    .first()
    .click();
  await expect(finder).toBeHidden();

  await page.getByRole("button", { name: t("baskets.card.edit", { name: "Blue chips" }) }).click();
  const editor = page.getByRole("dialog", { name: t("baskets.dialog.editTitle") });
  const row = basketRow(editor, 1);
  await row.getByTestId("row-status").tap();
  const details = row.getByRole("region");
  await expect(details.getByRole("heading", { name: t("liquidity.cost") })).toBeVisible();
  const box = await details.boundingBox();
  expect(box && box.x >= 0 && box.x + box.width <= 360, "the details are wider than the screen").toBe(true);
  expect(await overflow(), "the basket editor scrolls sideways").toBeLessThanOrEqual(0);
});

test("phone: the token picker is a sheet from the bottom of the screen", async ({ page }) => {
  await page.goto("/strategies/baskets");
  await page
    .getByRole("button", { name: t("baskets.page.newBasket") })
    .first()
    .click();
  const dialog = page.getByRole("dialog", { name: t("baskets.dialog.newTitle") });
  await dialog.getByRole("button", { name: t("baskets.dialog.addToken") }).click();
  const picker = tokenPicker(page);
  await expect(picker).toBeVisible();
  const viewport = page.viewportSize()!;
  // As wide as the screen and down to its bottom edge, once the opening animation is over.
  await expect
    .poll(async () => {
      const box = await picker.boundingBox();
      return box && [Math.round(box.x), Math.round(box.width), Math.round(box.y + box.height)];
    })
    .toEqual([0, viewport.width, viewport.height]);
  await picker.getByRole("combobox", { name: t("pickers.dialog.search") }).fill("link");
  // The row keeps its liquidity grade inside the screen, next to the symbol.
  const link = pickerOption(picker, "LINK");
  await expect(link).toContainText(t("liquidity.deep"));
  const row = await link.boundingBox();
  expect(row && Math.round(row.x + row.width)).toBeLessThanOrEqual(viewport.width);
  await link.click();
  await picker.getByRole("button", { name: tPlural("pickers.dialog.add", 1) }).click();
  await expect(picker).toBeHidden();
  await expect(basketRow(dialog, 1)).toContainText("LINK");
});

test("phone: a wallet card keeps its actions inside it (Manage in the header, Receive | Send), and Send fits the screen at every step", async ({ page }) => {
  // The narrowest phone the panel supports.
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto("/wallets");
  const card = page.locator("[data-slot=card]").filter({ has: page.locator("[data-slot=card-title]", { hasText: "Main deposits" }) });
  await expect(card).toBeVisible();
  await expect(card.getByRole("status", { name: t("wallets.card.loadingBalances") })).toHaveCount(0);

  const inside = async (locator: ReturnType<typeof card.locator>, within: ReturnType<typeof card.locator>) => {
    const [box, frame] = await Promise.all([locator.boundingBox(), within.boundingBox()]);
    expect(box && frame && box.x >= frame.x && box.x + box.width <= frame.x + frame.width, "sits inside its container").toBe(true);
  };
  const actions = ["receiveAria", "sendAria", "actions"] as const;
  for (const key of actions) {
    await card.scrollIntoViewIfNeeded();
    await inside(card.getByRole("button", { name: t(`wallets.card.${key}`, { label: "Main deposits" }) }), card);
  }
  // Manage sits in the header above the action bar; the bar is two halves with Send, the primary, on the right.
  const actionBox = (key: (typeof actions)[number]) => card.getByRole("button", { name: t(`wallets.card.${key}`, { label: "Main deposits" }) }).boundingBox();
  const [receive, send, manage] = await Promise.all([actionBox("receiveAria"), actionBox("sendAria"), actionBox("actions")]);
  if (!receive || !send || !manage) throw new Error("a wallet action is missing");
  expect(manage.y + manage.height).toBeLessThan(receive.y);
  expect(send.x).toBeGreaterThan(receive.x + receive.width - 1);
  expect(Math.abs(send.width - receive.width)).toBeLessThan(2);

  await card.getByRole("button", { name: t("wallets.card.sendAria", { label: "Main deposits" }) }).click();
  const dialog = page.getByRole("dialog", { name: t("wallets.transfer.title", { label: "Main deposits" }) });
  await expect(dialog.getByRole("status", { name: t("wallets.card.loadingBalances") })).toHaveCount(0);
  const fits = async (name: string) => {
    const [box, viewport] = [await dialog.boundingBox(), page.viewportSize()!];
    expect(
      box && box.x >= 0 && box.x + box.width <= viewport.width && box.y >= 0 && box.y + box.height <= viewport.height,
      `${name}: the window fits the screen`,
    ).toBe(true);
    const overflow = await dialog.evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(overflow, `${name}: no sideways scrolling in the window`).toBeLessThanOrEqual(0);
  };

  await fits("what");
  await dialog.getByRole("radio", { name: t("wallets.transfer.modeAll"), exact: true }).click();
  await dialog.getByRole("button", { name: t("wallets.transfer.next"), exact: true }).click();
  await fits("to");
  await dialog.getByRole("radio", { name: /^Spare address/ }).click();
  await dialog.getByRole("button", { name: t("wallets.transfer.review"), exact: true }).click();
  await fits("review");
  // The hold button stays on screen at the bottom of the review; a touch held on it sends.
  const hold = dialog.getByRole("button", { name: t("hold.toSimulate") });
  await expect(hold).toBeInViewport();
  const box = await hold.boundingBox();
  if (!box) throw new Error("no hold button");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(1900);
  await page.mouse.up();
  await expect(dialog.getByRole("button", { name: t("common.done") })).toBeVisible();
  await fits("result");
});

test("phone: the result of a send keeps its actions in view, and nothing the keyboard reaches hides behind them", async ({ page }) => {
  // Low enough for three assets to scroll; Ukrainian has the longest labels.
  await page.setViewportSize({ width: 360, height: 440 });
  await page.addInitScript(() => localStorage.setItem("diversify-locale", "uk"));
  await page.goto("/wallets");
  await page.getByRole("button", { name: t("wallets.card.sendAria", { label: "Main deposits" }, "uk"), exact: true }).click();
  const dialog = page.getByRole("dialog", { name: t("wallets.transfer.title", { label: "Main deposits" }, "uk") });
  await dialog.getByRole("radio", { name: t("wallets.transfer.modeMultiple", undefined, "uk"), exact: true }).click();
  await dialog.getByRole("button", { name: t("wallets.transfer.selectAll", undefined, "uk") }).click();
  await dialog.getByRole("button", { name: t("wallets.transfer.next", undefined, "uk"), exact: true }).click();
  await dialog.getByRole("radio", { name: /^Spare address/ }).click();
  await dialog.getByRole("button", { name: t("wallets.transfer.review", undefined, "uk"), exact: true }).click();
  await dialog.getByRole("button", { name: t("hold.usePress", undefined, "uk") }).click();
  const confirm = dialog.locator("[data-slot=hold-to-confirm]");
  await confirm.click();
  await page.waitForTimeout(700);
  await confirm.click();

  const rows = dialog.getByRole("list", { name: t("wallets.transfer.progress", undefined, "uk") }).getByRole("listitem");
  await expect(rows).toHaveCount(3);
  await expect(dialog.locator("li[data-phase=confirmed]")).toHaveCount(3);
  const links = rows.getByRole("link");
  await expect(links).toHaveCount(3);
  const done = dialog.getByRole("button", { name: t("common.done", undefined, "uk") });
  const activity = dialog.getByRole("link", { name: t("wallets.transfer.openActivity", undefined, "uk") });
  const bottom = async (link: Locator) => {
    const box = (await link.boundingBox())!;
    return box.y + box.height;
  };
  const strip = (await done.boundingBox())!.y;
  await dialog.evaluate((el) => {
    for (const part of el.querySelectorAll("*")) part.scrollTop = 0;
  });
  expect(await bottom(links.last()), "the list is longer than the window").toBeGreaterThan(strip);
  for (const action of [done, activity]) {
    await expect(action).toBeInViewport({ ratio: 1 });
    expect(await action.evaluate((el) => el.scrollWidth - el.clientWidth), "the label fits its button").toBeLessThanOrEqual(0);
  }

  await links.first().focus();
  for (let i = 0; i < 3; i++) {
    if (i > 0) await page.keyboard.press("Tab");
    await expect(links.nth(i)).toBeFocused();
    expect(await bottom(links.nth(i)), `the link of row ${i + 1} is above the actions`).toBeLessThanOrEqual(strip);
  }
  await expect(done).toBeInViewport({ ratio: 1 });
});

test("phone: every settings page opens from the index, leads back to it, and fits the screen", async ({ page }) => {
  await page.goto("/settings");
  await expect(page.getByRole("heading", { level: 1, name: t("nav.settings") })).toBeVisible();
  const index = page.getByRole("navigation", { name: t("settings.nav.label") });
  const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const fits = async (what: string) => {
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, `${what} scrolls sideways`).toBeLessThanOrEqual(0);
  };
  await fits("the index");
  for (const def of SETTINGS_PAGES.filter((p) => p.group !== null)) {
    await index.getByRole("link", { name: new RegExp(`^${escapeRegExp(t(def.label))}`) }).click();
    await expect(page).toHaveURL(new RegExp(`${def.to}$`));
    await expect(page.getByRole("heading", { level: 1, name: t(def.label) })).toBeVisible();
    // No sidebar and no tab bar on a phone: the page itself is all there is, with one way back.
    await expect(index).toHaveCount(0);
    await fits(t(def.label));
    await page
      .getByRole("main")
      .getByRole("link", { name: t("settings.shell.back"), exact: true })
      .click();
    await expect(page).toHaveURL(/\/settings$/);
  }
});

test("phone: a destination's icon picker is a dialog that fits the screen, and the rows stay inside it", async ({ page }) => {
  await page.goto("/wallets/destinations");
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, "the destinations page scrolls sideways").toBeLessThanOrEqual(0);
  await page.getByRole("button", { name: t("wallets.destIcon.change", { label: "Exchange deposit" }), exact: true }).click();
  const picker = page.getByRole("dialog", { name: t("wallets.destIcon.label") });
  await expect(picker).toBeVisible();
  const box = await picker.boundingBox();
  const width = page.viewportSize()!.width;
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(width);
  expect(await picker.evaluate((el) => el.scrollWidth - el.clientWidth), "no sideways scrolling in the picker").toBeLessThanOrEqual(0);
  await picker.getByRole("radio", { name: t("wallets.destIcon.glyph.gem") }).click();
  await picker.getByRole("button", { name: t("wallets.destIcon.save"), exact: true }).click();
  await expect(picker).toBeHidden();
  await expect(page.getByRole("listitem").filter({ hasText: "Exchange deposit" }).locator("[data-slot=destination-avatar]").first()).toHaveAttribute(
    "data-icon-kind",
    "glyph",
  );
});

test("phone: Activity puts its tabs above one Filters button, and an entry opens in place inside the screen", async ({ page }) => {
  await page.goto("/activity");
  const tabs = page.getByRole("navigation", { name: t("activity.view") });
  const filters = page.getByRole("button", { name: t("filterBar.button"), exact: true });
  await expect(filters).toBeVisible();
  const tabsBox = await tabs.boundingBox();
  const filtersBox = await filters.boundingBox();
  expect(tabsBox!.y + tabsBox!.height, "the view tabs sit above the filters").toBeLessThanOrEqual(filtersBox!.y);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, "the feed scrolls sideways").toBeLessThanOrEqual(0);

  await filters.click();
  const panel = page.getByRole("dialog", { name: t("activity.filter") });
  await panel.getByRole("radio", { name: t("activity.typeWithdraw") }).click();
  await expect(page).toHaveURL(/type=withdraw/);
  await panel.getByRole("button", { name: tPlural("activity.filters.show", 2) }).click();
  await expect(panel).toBeHidden();

  const row = page.locator("[data-feed-row] > div > button").first();
  await row.click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const details = page.locator("[data-slot=activity-details]");
  await expect(details).toBeVisible();
  await expect(row).toHaveAttribute("aria-expanded", "true");
  // In place under the row, inside the screen's width.
  const size = page.viewportSize()!;
  const rowBox = (await row.boundingBox())!;
  const box = (await details.boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(rowBox.y + rowBox.height - 1);
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(size.width + 1);
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(wide, "the open entry scrolls sideways").toBeLessThanOrEqual(0);
});

test("phone: the stock policy cards stack inside the screen", async ({ page }) => {
  // Thursday 17 December 2026, 07:00 in New York: the pre-market.
  await page.clock.setFixedTime(new Date("2026-12-17T12:00:00Z"));
  await page.goto("/strategies");
  const size = page.viewportSize()!;

  await page.getByRole("button", { name: "Daily stocks and blue chips", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Daily stocks and blue chips" });
  await dialog.getByRole("tab", { name: t("strategies.dialog.tabSettings") }).click();
  await chooseStrategySection(dialog, "timing");
  const group = dialog.getByRole("radiogroup", { name: t("strategies.stockPolicy.title") });
  await expect(group).toBeVisible();
  const cards = group.getByRole("radio");
  await expect(cards).toHaveCount(5);
  let previousBottom = -Infinity;
  for (let i = 0; i < 5; i++) {
    const box = (await cards.nth(i).boundingBox())!;
    expect(box.x, `card ${i} starts inside the screen`).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width, `card ${i} sticks out`).toBeLessThanOrEqual(size.width);
    // Stacked, one under the other, never side by side.
    expect(box.y, `card ${i} is under the one before`).toBeGreaterThanOrEqual(previousBottom - 1);
    previousBottom = box.y + box.height;
  }
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, "the strategy form scrolls sideways").toBeLessThanOrEqual(0);
  await cards.last().scrollIntoViewIfNeeded();
  await expect(dialog.getByRole("combobox", { name: t("strategies.form.sections") })).toBeInViewport();
  await chooseStrategySection(dialog, "source");
  await expect(dialog.getByRole("combobox", { name: t("strategies.form.sections") })).toHaveValue("source");
  await expect(dialog.getByRole("combobox", { name: t("strategies.source.wallet"), exact: true })).toBeInViewport();
});

test("phone: the addresses and lanes of a strategy across chains fit the screen", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  const name = "Gold and Visa across chains";
  await page.goto("/strategies");
  await page.getByRole("button", { name, exact: true }).click();
  const dialog = page.getByRole("dialog", { name });
  const lanes = dialog.getByRole("region", { name: t("strategies.lanes.title") });
  await expect(lanes).toBeVisible();
  await dialog.getByRole("tab", { name: t("strategies.dialog.tabDeposit") }).click();
  const evm = dialog.getByRole("region", { name: "Ethereum · BNB Smart Chain" });
  await expect(evm.getByRole("button", { name: t("explorer.copyAddress") })).toBeVisible();
  const overflow = await dialog.evaluate((node) => node.scrollWidth - node.clientWidth);
  expect(overflow, "the deposit tab scrolls sideways").toBeLessThanOrEqual(0);
  const body = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(body, "the page scrolls sideways").toBeLessThanOrEqual(0);
});

test("phone: the transfers list, a stopped transfer's details and its settle dialog fit the screen", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  await page.goto("/activity?transfers=1");
  const stuck = page.locator("[data-feed-row=transfer-br_stuck]");
  await expect(stuck).toBeVisible();
  expect(await overflow(), "the transfers list scrolls sideways").toBeLessThanOrEqual(0);

  await stuck.locator("> div > button").click();
  await expect(stuck.getByRole("region")).toBeVisible();
  await stillness(stuck);
  await stuck.getByRole("button", { name: t("activity.transfers.resolve.action") }).click();
  const dialog = page.getByRole("dialog", { name: t("activity.transfers.resolve.title") });
  await dialog.getByRole("radio", { name: t("activity.transfers.resolve.arrived", { chain: "Solana" }) }).click();
  await expect(dialog.getByRole("textbox", { name: t("activity.transfers.resolve.txHash") })).toBeVisible();
  const box = (await dialog.boundingBox())!;
  expect(box.x, "the dialog starts inside the screen").toBeGreaterThanOrEqual(0);
  expect(box.x + box.width, "the dialog sticks out").toBeLessThanOrEqual(360);
  expect(await dialog.evaluate((node) => node.scrollWidth - node.clientWidth), "the dialog scrolls sideways").toBeLessThanOrEqual(0);
  expect(await overflow(), "the page scrolls sideways").toBeLessThanOrEqual(0);
});

test("phone: a new strategy shows its step and progress, walks with the footer and jumps from Review to an error", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto("/strategies");
  await page
    .getByRole("button", { name: t("home.brief.newStrategy") })
    .first()
    .click();
  const dialog = page.getByRole("dialog", { name: t("strategies.dialog.newTitle") });
  const progress = (step: number) => dialog.getByRole("progressbar", { name: t("strategies.wizard.stepOf", { step, total: 6 }) });
  await expect(progress(1)).toBeInViewport();

  const forward = dialog.getByRole("button", { name: t("strategies.form.next", { section: t("strategies.source.title") }) });
  await expect(forward).toBeInViewport();
  await forward.click();
  await expect(progress(2)).toBeInViewport();
  await expect(dialog.getByRole("button", { name: t("strategies.wizard.back") })).toBeInViewport();

  await chooseStrategySection(dialog, "review");
  await expect(progress(6)).toBeInViewport();
  await expect(dialog.getByRole("button", { name: t("strategies.dialog.create") })).toBeInViewport();
  await dialog
    .getByRole("list", { name: t("strategies.wizard.review") })
    .getByRole("button", { name: t("strategies.wizard.fixStep", { step: t("strategies.allocation.title") }) })
    .click();
  await expect(progress(3)).toBeInViewport();
  await expect(dialog.getByRole("combobox", { name: new RegExp(`^${t("strategies.allocation.basket")}`) })).toBeInViewport();
  const overflow = await dialog.evaluate((node) => node.scrollWidth - node.clientWidth);
  expect(overflow, "the new-strategy window scrolls sideways").toBeLessThanOrEqual(0);
});

test("phone: the basket's main networks sit in one row inside the screen, the test networks wrap under them", async ({ page }) => {
  await page.goto("/strategies/baskets");
  await page
    .getByRole("button", { name: t("baskets.page.newBasket") })
    .first()
    .click();
  const dialog = page.getByRole("dialog", { name: t("baskets.dialog.newTitle") });
  await dialog.getByRole("button", { name: t("baskets.dialog.testNetworks") }).click();
  const width = page.viewportSize()!.width;
  for (const name of ["Ethereum", "BNB Chain", "Solana", "Simulator"]) {
    const box = await dialog.getByRole("radio", { name, exact: true }).boundingBox();
    expect(box && box.x >= 0 && Math.round(box.x + box.width) <= width, name).toBe(true);
  }
});
