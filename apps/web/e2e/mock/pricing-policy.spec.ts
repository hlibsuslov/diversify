import type { Locator, Page } from "@playwright/test";
import { chooseStrategySection, goTo } from "../support/app.ts";
import { expect, test } from "../support/fixtures.ts";
import { t, tPlural } from "../support/i18n.ts";
import { untranslatedKeys } from "../support/untranslated.ts";
import type { Locale } from "../../src/lib/i18n/core.ts";

// When a strategy buys stocks is a decision of its own ("When to buy stocks"): the policies as cards with the time of the next
// possible buy under each, the premium limit with an example, a default for new strategies in Settings, and the market now in the top bar.

const STRATEGY = "Daily stocks and blue chips";
const POLICIES = ["ANY_TIME_DEX", "EXTENDED_HOURS", "STRICT_MARKET_HOURS", "ADAPTIVE", "TWENTY_FOUR_SEVEN_VERIFIED"] as const;
type Policy = (typeof POLICIES)[number];

/** Thursday 17 December 2026, 07:00 in New York: the pre-market. The regular session opens at 14:30 UTC. */
const PRE_MARKET = new Date("2026-12-17T12:00:00Z");
/** Saturday noon: the US market is closed for the weekend. */
const WEEKEND = new Date("2026-12-19T12:00:00Z");

test.beforeEach(async ({ page }) => {
  // The mock's market, the cards' countdown and the strategies' waits all read the clock: a fixed one makes the texts known.
  await page.clock.setFixedTime(PRE_MARKET);
});

const name = (policy: Policy, locale: Locale = "en") => t(`strategies.policy.${policy}.name`, undefined, locale);

/** The strategy's window on its Settings tab, with the stock section in view. */
async function openSettings(page: Page): Promise<Locator> {
  await page.goto("/strategies");
  await page.getByRole("button", { name: STRATEGY, exact: true }).click();
  const dialog = page.getByRole("dialog", { name: STRATEGY });
  await dialog.getByRole("tab", { name: t("strategies.dialog.tabSettings") }).click();
  await chooseStrategySection(dialog, "timing");
  await expect(policyGroup(dialog)).toBeVisible();
  return dialog;
}

const policyGroup = (scope: Locator, locale: Locale = "en") => scope.getByRole("radiogroup", { name: t("strategies.stockPolicy.title", undefined, locale) });
const card = (scope: Locator, policy: Policy, locale: Locale = "en") =>
  policyGroup(scope, locale).getByRole("radio", { name: name(policy, locale), exact: true });
const premium = (scope: Locator) => scope.getByRole("textbox", { name: new RegExp(`^${t("strategies.costs.premium")}`) });
const save = (scope: Locator) => scope.getByRole("button", { name: t("strategies.dialog.saveChanges") });
/** What a card's strip draws for each part of the day: pre, regular, post, overnight, closed (the weekend). */
const strip = async (scope: Locator, policy: Policy) =>
  card(scope, policy)
    .locator("[data-phase]")
    .evaluateAll((parts) => parts.map((p) => `${p.getAttribute("data-phase")}:${p.getAttribute("data-mode")}`));

test("When to buy stocks: a card per policy with its name and when it buys, the recommended one marked, the safest two too", async ({ page }) => {
  const dialog = await openSettings(page);
  const group = policyGroup(dialog);

  await test.step("every policy is a card with a strip of the day, and says in words when it buys to a screen reader", async () => {
    await expect(group.getByRole("radio")).toHaveCount(POLICIES.length);
    for (const policy of POLICIES) {
      await expect(card(dialog, policy)).toBeVisible();
      await expect(card(dialog, policy).locator("[data-phase]")).toHaveCount(5);
      await expect(card(dialog, policy)).toHaveAccessibleDescription(new RegExp(t(`strategies.policy.${policy}.when`).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    }
    // One key for every strip: the parts of the day and what the fills mean.
    await expect(dialog.getByText(t("strategies.stockPolicy.legend.dex"), { exact: true })).toBeVisible();
    await expect(dialog.getByText(t("strategies.stockPolicy.scale.regular"), { exact: true })).toBeVisible();
  });

  await test.step("buying at once is the recommended one; strict and verified are the safest and may wait", async () => {
    await expect(group.getByText(t("strategies.stockPolicy.recommended"))).toHaveCount(1);
    await expect(card(dialog, "ANY_TIME_DEX").getByText(t("strategies.stockPolicy.recommended"))).toBeVisible();
    await expect(group.getByText(t("strategies.stockPolicy.safest"))).toHaveCount(2);
    for (const policy of ["STRICT_MARKET_HOURS", "TWENTY_FOUR_SEVEN_VERIFIED"] as const)
      await expect(card(dialog, policy).getByText(t("strategies.stockPolicy.safest"))).toBeVisible();
  });

  await test.step("the strips show when each buys and against which price: at once uses the DEX price only on the weekend", async () => {
    await expect(card(dialog, "ANY_TIME_DEX")).toBeChecked();
    expect(await strip(dialog, "ANY_TIME_DEX")).toEqual(["pre:reference", "regular:reference", "post:reference", "overnight:reference", "closed:dex"]);
    expect(await strip(dialog, "STRICT_MARKET_HOURS")).toEqual(["pre:waits", "regular:reference", "post:waits", "overnight:waits", "closed:waits"]);
    expect(await strip(dialog, "EXTENDED_HOURS")).toEqual(["pre:reference", "regular:reference", "post:reference", "overnight:waits", "closed:waits"]);
    expect(await strip(dialog, "TWENTY_FOUR_SEVEN_VERIFIED")).toEqual([
      "pre:reference",
      "regular:reference",
      "post:reference",
      "overnight:reference",
      "closed:waits",
    ]);
    await card(dialog, "STRICT_MARKET_HOURS").click();
    await expect(card(dialog, "STRICT_MARKET_HOURS")).toBeChecked();
  });

  await test.step("the timing section marks the edit and the cost settings have their own section", async () => {
    const sections = dialog.getByRole("navigation", { name: t("strategies.form.sections") });
    await expect(sections.getByRole("button", { name: `${t("strategies.timing.label")}, ${t("strategies.form.edited")}` })).toHaveAttribute(
      "aria-current",
      "true",
    );
    await expect(dialog.getByRole("combobox", { name: t("strategies.stockPolicy.title") })).toHaveCount(0);
    await chooseStrategySection(dialog, "costs");
    await expect(policyGroup(dialog)).toHaveCount(0);
    await expect(dialog.getByRole("radiogroup", { name: t("strategies.fee.label") })).toBeVisible();
  });
});

test("the cards are an accessible radio group: reachable by keyboard, arrows move the choice", async ({ page }) => {
  const dialog = await openSettings(page);
  // A key held for a moment, as a hand does: the group moves focus after the key goes down and checks what takes it while it is held.
  const press = (key: string) => page.keyboard.press(key, { delay: 80 });
  await card(dialog, "ANY_TIME_DEX").focus();
  await expect(card(dialog, "ANY_TIME_DEX")).toBeFocused();
  await press("ArrowDown");
  await expect(card(dialog, "EXTENDED_HOURS")).toBeChecked();
  await expect(card(dialog, "EXTENDED_HOURS")).toBeFocused();
  await press("ArrowDown");
  await expect(card(dialog, "STRICT_MARKET_HOURS")).toBeChecked();
  await press("ArrowUp");
  await expect(card(dialog, "EXTENDED_HOURS")).toBeChecked();
  // The group is one tab stop: Tab leaves it for the next field, which is the premium limit.
  await page.keyboard.press("Tab");
  await expect(premium(dialog)).toBeFocused();
});

test("each card says when the next buy could run: now, or at a time in UTC with the wait", async ({ page }) => {
  const dialog = await openSettings(page);
  const line = (policy: Policy, text: string) => expect(card(dialog, policy).getByText(text, { exact: true })).toBeVisible();

  await test.step("pre-market: the issuer's price covers it, so five of the policies differ only in the session", async () => {
    await line("ANY_TIME_DEX", t("strategies.stockPolicy.nextShort.now"));
    await line("EXTENDED_HOURS", t("strategies.stockPolicy.nextShort.now"));
    await line("TWENTY_FOUR_SEVEN_VERIFIED", t("strategies.stockPolicy.nextShort.now"));
    // Strict waits for the open: 09:30 New York is 14:30 UTC, two and a half hours from 12:00.
    await line("STRICT_MARKET_HOURS", t("strategies.stockPolicy.nextShort.at", { when: "14:30 UTC", span: "2 h 30 min" }));
    // Adaptive wants two agreeing prices outside the session and the mock has one source.
    await line("ADAPTIVE", t("strategies.stockPolicy.nextShort.at", { when: "14:30 UTC", span: "2 h 30 min" }));
    // In words, for a screen reader: now, against the share price.
    await expect(card(dialog, "ANY_TIME_DEX")).toHaveAccessibleDescription(new RegExp(t("strategies.stockPolicy.next.reference")));
  });

  await test.step("a weekend: buying at once goes at the DEX price, the others wait for their window with the weekday", async () => {
    await page.clock.setFixedTime(WEEKEND);
    await page.reload();
    await page.getByRole("button", { name: STRATEGY, exact: true }).click();
    const again = page.getByRole("dialog", { name: STRATEGY });
    await again.getByRole("tab", { name: t("strategies.dialog.tabSettings") }).click();
    await chooseStrategySection(again, "timing");
    await expect(card(again, "ANY_TIME_DEX").getByText(t("strategies.stockPolicy.nextShort.now"), { exact: true })).toBeVisible();
    await expect(card(again, "ANY_TIME_DEX")).toHaveAccessibleDescription(new RegExp(t("strategies.stockPolicy.next.dex")));
    // Monday 14:30 UTC, two days and two and a half hours from Saturday noon.
    await expect(
      card(again, "STRICT_MARKET_HOURS").getByText(t("strategies.stockPolicy.nextShort.at", { when: "Mon 14:30 UTC", span: "2 d 2 h" })),
    ).toBeVisible();
    // The overnight session opens Sunday evening in New York (Monday 01:00 UTC) and the issuer prices it.
    await expect(
      card(again, "TWENTY_FOUR_SEVEN_VERIFIED").getByText(t("strategies.stockPolicy.nextShort.at", { when: "Mon 01:00 UTC", span: "1 d 13 h" })),
    ).toBeVisible();
  });
});

test("the premium limit is drawn as a scale with the strategy's own stock on it: waits over the limit, buys under it", async ({ page }) => {
  const dialog = await openSettings(page);
  const verdict = (word: "buys" | "waits") => dialog.getByText(`→ ${t(`strategies.stockPolicy.gauge.${word}`)}`, { exact: true });

  await test.step("TSLAx trades 3.2% above its share: with the limit at 2% it waits, at 4% it buys", async () => {
    await expect(premium(dialog)).toHaveValue("2");
    await expect(dialog.getByText("TSLAx 3.2%", { exact: true })).toBeVisible();
    await expect(verdict("waits")).toBeVisible();
    // The same in words, for a screen reader.
    await expect(dialog.getByText(t("strategies.stockPolicy.liveWaits", { symbol: "TSLAx", premium: "3.2%", limit: "2%", needed: "4%" }))).toBeAttached();
    await premium(dialog).fill("4");
    await expect(verdict("buys")).toBeVisible();
    await expect(dialog.getByText(t("strategies.stockPolicy.liveBuys", { symbol: "TSLAx", premium: "3.2%", limit: "4%" }))).toBeAttached();
  });

  await test.step("a blank limit checks no premium: no scale", async () => {
    await premium(dialog).fill("");
    await expect(dialog.getByText("TSLAx 3.2%", { exact: true })).toHaveCount(0);
  });
});

test("most over the last close: for buying at once only, blank means off, a wrong value is refused", async ({ page }) => {
  const dialog = await openSettings(page);
  const lastClose = dialog.getByRole("textbox", { name: new RegExp(`^${t("strategies.stockPolicy.lastClose")}`) });
  const rail = dialog.getByRole("navigation", { name: t("strategies.form.sections") });

  await expect(lastClose).toBeVisible();
  await expect(lastClose).toHaveValue("");
  await expect(lastClose).toHaveAttribute("placeholder", t("strategies.stockPolicy.off"));

  await lastClose.fill("60");
  await expect(dialog.getByText(t("strategies.errors.lastClose"))).toBeVisible();
  await expect(rail.getByRole("button", { name: `${t("strategies.timing.label")}, ${t("strategies.form.hasError")}` })).toBeVisible();

  await lastClose.fill("5");
  await expect(dialog.getByText(t("strategies.errors.lastClose"))).toBeHidden();
  await expect(rail.getByRole("button", { name: `${t("strategies.timing.label")}, ${t("strategies.form.edited")}` })).toBeVisible();
  await expect(lastClose).toHaveValue("5");

  // No other policy has the guard.
  await card(dialog, "STRICT_MARKET_HOURS").click();
  await expect(lastClose).toHaveCount(0);
});

test("a saved choice is kept, and a policy that needs a share price to check against refuses a blank premium limit", async ({ page }) => {
  const dialog = await openSettings(page);

  await test.step("extended hours with no limit: no limit, no save", async () => {
    await card(dialog, "EXTENDED_HOURS").click();
    await expect(dialog.getByText(t("strategies.policy.extendedNote"))).toBeVisible();
    await premium(dialog).fill("");
    await save(dialog).click();
    await expect(dialog.getByText(t("strategies.errors.premiumNeeded"))).toBeVisible();
    await expect(
      dialog
        .getByRole("navigation", { name: t("strategies.form.sections") })
        .getByRole("button", { name: `${t("strategies.timing.label")}, ${t("strategies.form.hasError")}` }),
    ).toBeVisible();
    // The strict policy and buying at once need no such limit.
    await card(dialog, "STRICT_MARKET_HOURS").click();
    await expect(dialog.getByText(t("strategies.errors.premiumNeeded"))).toBeHidden();
    await card(dialog, "ANY_TIME_DEX").click();
    await expect(dialog.getByText(t("strategies.errors.premiumNeeded"))).toBeHidden();
  });

  await test.step("verified price only, with a limit, is saved and comes back checked", async () => {
    await card(dialog, "TWENTY_FOUR_SEVEN_VERIFIED").click();
    await premium(dialog).fill("1.5");
    await save(dialog).click();
    await expect(page.getByText(t("strategies.dialog.updated"))).toBeVisible();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: STRATEGY, exact: true }).click();
    const again = page.getByRole("dialog", { name: STRATEGY });
    await again.getByRole("tab", { name: t("strategies.dialog.tabSettings") }).click();
    await chooseStrategySection(again, "timing");
    await expect(card(again, "TWENTY_FOUR_SEVEN_VERIFIED")).toBeChecked();
    await expect(premium(again)).toHaveValue("1.5");
  });
});

test("a new strategy starts on the default from Settings", async ({ page }) => {
  await page.goto("/settings");
  const pricing = page.getByRole("region", { name: t("settings.pricing.title") });
  const choose = pricing.getByRole("combobox", { name: t("settings.pricing.defaultLabel") });
  // Buying at once is the default until the owner changes it.
  await expect(choose).toContainText(name("ANY_TIME_DEX"));

  await choose.click();
  await page.getByRole("option", { name: name("STRICT_MARKET_HOURS"), exact: true }).click();
  await expect(page.getByText(t("settings.pricing.saved"))).toBeVisible();
  await expect(choose).toContainText(name("STRICT_MARKET_HOURS"));

  // In-app navigation: the mock keeps its data in the page, so a reload would start it over.
  await goTo(page, "strategies");
  await page
    .getByRole("button", { name: t("home.brief.newStrategy") })
    .first()
    .click();
  const dialog = page.getByRole("dialog", { name: t("strategies.dialog.newTitle") });
  // The section is there once the basket holds a stock.
  await expect(policyGroup(dialog)).toHaveCount(0);
  await dialog.getByRole("combobox", { name: new RegExp(`^${t("strategies.allocation.basket")}`) }).click();
  await page.getByRole("option", { name: "Tokenized stocks" }).click();
  await expect(card(dialog, "STRICT_MARKET_HOURS")).toBeChecked();
  // Picking another one for this strategy is still the person's call.
  await card(dialog, "EXTENDED_HOURS").click();
  await expect(card(dialog, "EXTENDED_HOURS")).toBeChecked();
});

test("Settings: apply a policy to existing strategies: the preview first, then the change, and the card says it", async ({ page }) => {
  await page.goto("/strategies");
  const stocksCard = page.locator("[data-slot=card]").filter({ has: page.getByRole("button", { name: STRATEGY, exact: true }) });

  await test.step("before: buying at once, and the TSLAx premium is why a token waits, not a session", async () => {
    await expect(stocksCard.getByText(t("strategies.brief.policy.ANY_TIME_DEX"))).toBeVisible();
    await expect(stocksCard.getByText(t("strategies.stockWait.premium", { symbol: "TSLAx", premium: "3.2%", limit: "2%" }))).toBeVisible();
    await expect(stocksCard.getByText(/session/i)).toHaveCount(0);
  });

  await goTo(page, "settings");
  const pricing = page.getByRole("region", { name: t("settings.pricing.title") });
  await pricing.getByRole("button", { name: t("settings.pricing.apply") }).click();
  const dialog = page.getByRole("dialog", { name: t("settings.pricing.dialog.title") });
  await expect(dialog.getByText(t("settings.pricing.dialog.desc"))).toBeVisible();
  // It opens on the default policy: nothing to change yet.
  await expect(dialog.getByRole("combobox", { name: t("settings.pricing.dialog.policy") })).toContainText(name("ANY_TIME_DEX"));
  await expect(dialog.getByText(t("settings.pricing.dialog.nothing"))).toBeVisible();
  await expect(dialog.getByRole("button", { name: tPlural("settings.pricing.dialog.confirm", 0) })).toBeDisabled();

  await test.step("the preview lists what changes, from and to, and how many unsigned buys are replanned", async () => {
    await dialog.getByRole("combobox", { name: t("settings.pricing.dialog.policy") }).click();
    await page.getByRole("option", { name: name("STRICT_MARKET_HOURS"), exact: true }).click();
    await expect(dialog.getByText(`${tPlural("settings.pricing.dialog.changes", 1)} · ${tPlural("settings.pricing.dialog.replanned", 2)}`)).toBeVisible();
    const row = dialog
      .getByRole("list", { name: t("settings.pricing.dialog.list") })
      .getByRole("listitem")
      .filter({ hasText: STRATEGY });
    await expect(row).toContainText(`${t("strategies.brief.policy.ANY_TIME_DEX")} → ${t("strategies.brief.policy.STRICT_MARKET_HOURS")}`);
    await expect(row).toContainText(tPlural("settings.pricing.dialog.replannedRow", 2));
  });

  await test.step("applying changes the strategy and says how many changed", async () => {
    await dialog.getByRole("button", { name: tPlural("settings.pricing.dialog.confirm", 1) }).click();
    await expect(page.getByText(t("settings.pricing.dialog.done"))).toBeVisible();
    await expect(page.getByText(tPlural("settings.pricing.dialog.doneDetail", 1))).toBeVisible();
    await expect(dialog).toBeHidden();
  });

  await test.step("after: the strategy's chip shows the new policy and why it waits, in one line", async () => {
    await goTo(page, "strategies");
    await expect(stocksCard.getByText(t("strategies.brief.policy.STRICT_MARKET_HOURS"))).toBeVisible();
    // Both of its stocks wait for the open: counted, with the reason they share and when.
    await expect(
      stocksCard.getByText(`${tPlural("strategies.stockWait.many", 2)} · ${t("strategies.stockWait.group.session", { time: "14:30 UTC" })}`),
    ).toBeVisible();
  });
});

test("Settings: a strategy that has no premium limit is skipped and says so", async ({ page }) => {
  // The strategy first moves to the strict policy with no limit (allowed there); the extended policy needs one.
  const strategy = await openSettings(page);
  await card(strategy, "STRICT_MARKET_HOURS").click();
  await premium(strategy).fill("");
  await save(strategy).click();
  await expect(page.getByText(t("strategies.dialog.updated"))).toBeVisible();

  await goTo(page, "settings");
  await page
    .getByRole("region", { name: t("settings.pricing.title") })
    .getByRole("button", { name: t("settings.pricing.apply") })
    .click();
  const dialog = page.getByRole("dialog", { name: t("settings.pricing.dialog.title") });
  await dialog.getByRole("combobox", { name: t("settings.pricing.dialog.policy") }).click();
  await page.getByRole("option", { name: name("EXTENDED_HOURS"), exact: true }).click();
  await expect(dialog.getByText(t("settings.pricing.dialog.needsPremium"))).toBeVisible();
  await expect(dialog.getByText(t("settings.pricing.dialog.nothing"))).toBeVisible();
  await expect(dialog.getByRole("button", { name: tPlural("settings.pricing.dialog.confirm", 0) })).toBeDisabled();
  await dialog.getByRole("button", { name: t("common.cancel") }).click();
  await expect(dialog).toBeHidden();
});

test("the strategy's overview says its policy, why stocks wait and when the next buy could run", async ({ page }) => {
  await page.goto("/strategies");
  await page.getByRole("button", { name: STRATEGY, exact: true }).click();
  const dialog = page.getByRole("dialog", { name: STRATEGY });
  const summary = dialog.getByRole("region", { name: t("strategies.overview.summary") });
  await expect(summary.getByText(t("strategies.brief.policy.ANY_TIME_DEX"))).toBeVisible();
  await expect(summary.getByText(t("strategies.stockWait.premium", { symbol: "TSLAx", premium: "3.2%", limit: "2%" }))).toBeVisible();

  const readiness = dialog.getByRole("region", { name: t("strategies.readiness.title") });
  await expect(readiness.getByText(t("strategies.stockPolicy.nextShort.now"), { exact: true })).toBeVisible();
  await expect(readiness.getByText(t("strategies.stockPolicy.next.reference"))).toBeAttached();
  // The token set aside says its numbers, and under buying at once the session is never the reason.
  await readiness.getByText(t("strategies.readiness.label.deferred")).click();
  await expect(readiness.getByText(t("strategies.readiness.hold.premium", { premium: "3.2%", limit: "2%" }))).toBeVisible();
  await expect(dialog.getByText(t("strategies.readiness.label.awaiting_session"))).toHaveCount(0);
});

test("the market status in the top bar: the session now and when it changes, and which sources price the share", async ({ page }) => {
  await page.goto("/strategies");
  const pill = page.getByRole("button", { name: t("market.trigger", { phase: t("market.phase.pre"), until: t("market.until", { time: "14:30 UTC" }) }) });
  await expect(pill).toBeVisible();
  await expect(pill).toContainText(t("market.phase.pre"));

  await pill.click();
  const popover = page.getByRole("dialog");
  await expect(popover.getByText(t("market.title"))).toBeVisible();
  await expect(popover.getByText(t("market.next", { phase: t("market.phase.regular"), time: "14:30 UTC", span: "2 h 30 min" }))).toBeVisible();
  await expect(popover.getByText(tPlural("market.pricedNow", 1))).toBeVisible();

  const issuer = popover.getByRole("listitem").filter({ hasText: "xStocks (issuer API)" });
  await expect(issuer).toContainText(t("market.source.live"));
  await expect(issuer).toContainText(`${t("market.covers.regular")} · ${t("market.covers.extended")} · ${t("market.covers.overnight")}`);
  const pyth = popover.getByRole("listitem").filter({ hasText: "Pyth (US equity feeds)" });
  await expect(pyth).toContainText(t("market.source.off"));

  // Escape closes it and returns focus to the pill.
  await page.keyboard.press("Escape");
  await expect(popover).toBeHidden();
  await expect(pill).toBeFocused();
});

test("the market status on a weekend says it is closed and that nothing prices the share", async ({ page }) => {
  await page.clock.setFixedTime(WEEKEND);
  await page.goto("/strategies");
  // The overnight session starts Sunday evening in New York: Monday 01:00 UTC.
  const pill = page.getByRole("button", {
    name: t("market.trigger", { phase: t("market.phase.closed"), until: t("market.until", { time: "Mon 01:00 UTC" }) }),
  });
  await pill.click();
  const popover = page.getByRole("dialog");
  await expect(popover.getByText(t("market.unpricedNow"))).toBeVisible();
  await expect(popover.getByText(t("market.next", { phase: t("market.phase.overnight"), time: "Mon 01:00 UTC", span: "1 d 13 h" }))).toBeVisible();
});

test("in Ukrainian the cards, the premium example, Settings and the market element are translated", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("diversify-locale", "uk"));
  await page.goto("/strategies");
  await page.getByRole("button", { name: STRATEGY, exact: true }).click();
  const dialog = page.getByRole("dialog", { name: STRATEGY });
  await dialog.getByRole("tab", { name: t("strategies.dialog.tabSettings", undefined, "uk") }).click();
  await chooseStrategySection(dialog, "timing", "uk");
  await expect(dialog.getByRole("radiogroup", { name: t("strategies.stockPolicy.title", undefined, "uk") })).toBeVisible();
  await expect(dialog.getByText(t("strategies.stockPolicy.recommended", undefined, "uk"))).toBeVisible();
  await expect(
    card(dialog, "STRICT_MARKET_HOURS", "uk").getByText(t("strategies.stockPolicy.nextShort.at", { when: "14:30 UTC", span: "2 год 30 хв" }, "uk")),
  ).toBeVisible();
  expect(await untranslatedKeys(page), "untranslated in the stock section").toEqual([]);
  await page.keyboard.press("Escape");

  await expect(page.getByRole("button", { name: new RegExp(t("market.phase.pre", undefined, "uk")) })).toBeVisible();
  await page.goto("/settings");
  await expect(page.getByRole("region", { name: t("settings.pricing.title", undefined, "uk") })).toBeVisible();
  expect(await untranslatedKeys(page), "untranslated in Settings").toEqual([]);
});
