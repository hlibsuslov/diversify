import type { Locator, Page } from "@playwright/test";
import { chooseStrategySection, createStrategy } from "../support/app.ts";
import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

// The strategy cards list their rules, while the settings navigation marks edits and errors.

const NAME = "Solana majors at $20";

test("strategy pairs align rule rows even when one card has a progress bar", async ({ page }) => {
  await page.setViewportSize({ width: 1798, height: 974 });
  await page.goto("/strategies");
  const rules = page.getByRole("list", { name: t("strategies.cards.rules") });
  await expect(rules.nth(2)).toBeVisible();
  for (const width of [1798, 980]) {
    await page.setViewportSize({ width, height: 974 });
    const [left, right, below] = await rules.evaluateAll((lists) =>
      lists.map((list) => ({
        x: list.getBoundingClientRect().x,
        rows: Array.from(list.children, (item) => Math.round(item.getBoundingClientRect().y)),
      })),
    );
    expect(left!.rows).toEqual(right!.rows);
    expect(right!.x).toBeGreaterThan(left!.x);
    expect(below!.x).toBe(left!.x);
    expect(below!.rows[0]).toBeGreaterThan(left!.rows[0]!);
  }
});

test("a card lists its rules and the pot against its target", async ({ page }) => {
  await page.goto("/strategies");
  const rules = page.getByRole("list", { name: t("strategies.cards.rules") }).first();
  await expect(rules).toBeVisible();
  // Solana majors buys when the pot reaches $20 and holds $14.20.
  await expect(page.getByRole("progressbar", { name: t("strategies.status.potProgress", { pot: "$14.20", target: "$20.00" }) })).toBeVisible();
  await expect(page.getByText(t("strategies.glance.toGo", { amount: "$5.80" }))).toBeVisible();
});

test("the strategy overview leads with the asset names and spells out readiness", async ({ page }) => {
  const name = "Weekly rotation from ETH and USDC";
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/strategies");
  await page.getByRole("button", { name, exact: true }).click();
  const dialog = page.getByRole("dialog", { name });
  const summary = dialog.getByRole("region", { name: t("strategies.overview.summary") });
  const assets = summary.getByRole("list", { name: t("strategies.overview.assets") });
  await expect(assets.getByRole("listitem")).toHaveCount(3);
  for (const symbol of ["LINK", "UNI", "AAVE"]) {
    await expect(assets.getByText(symbol, { exact: true })).toBeVisible();
  }
  await expect(summary.getByText(t("strategies.overview.readyCount", { ready: 3, total: 3 }), { exact: true })).toBeVisible();
  await expect(summary).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(dialog.getByRole("region", { name: t("strategies.overview.nextBuy"), exact: true })).toHaveCSS("border-left-width", "0px");

  await page.setViewportSize({ width: 360, height: 740 });
  await expect(assets.getByText("LINK", { exact: true })).toBeInViewport();
  expect(await summary.evaluate((node) => node.scrollWidth - node.clientWidth)).toBe(0);
  await expect(dialog.getByRole("button", { name: t("strategies.overview.previewNext") })).toBeVisible();
});

test("the estimated split distinguishes a deferred stock from what can be bought", async ({ page }) => {
  const name = "Daily stocks and blue chips";
  await page.goto("/strategies");
  await page.getByRole("button", { name, exact: true }).click();
  const dialog = page.getByRole("dialog", { name });
  const split = dialog.getByRole("list", { name: t("strategies.overview.estimate") });
  const deferred = t("strategies.readiness.label.deferred");
  await expect(split.getByRole("listitem").filter({ hasText: "TSLAx" })).toContainText(deferred);
  await expect(split.getByRole("listitem").filter({ hasText: "LINK" })).not.toContainText(deferred);
  await expect(dialog.getByRole("meter")).toHaveAttribute("aria-valuenow", "2");
  await page.setViewportSize({ width: 360, height: 740 });
  await expect.poll(() => dialog.getByRole("tabpanel").evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
});

test("deposit stablecoins switch independently on a phone without enabling the native coin", async ({ page }) => {
  const name = "Daily stocks and blue chips";
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto("/strategies");
  await page.getByRole("button", { name, exact: true }).click();
  const dialog = page.getByRole("dialog", { name });
  await dialog.getByRole("tab", { name: t("strategies.dialog.tabSettings") }).click();
  await chooseStrategySection(dialog, "source");
  const stables = dialog.getByRole("group", { name: t("strategies.trigger.stablecoins") });
  const usdc = stables.getByRole("switch", { name: "USDC" });
  const usdt = stables.getByRole("switch", { name: "USDT" });
  await expect(usdc).toBeChecked();
  await expect(usdt).toBeChecked();
  await expect(stables).toBeInViewport({ ratio: 0.99 });
  await stables.getByText("USDC", { exact: true }).click();
  await expect(usdc).not.toBeChecked();
  await expect(usdt).toBeChecked();
  await usdc.press("Space");
  await expect(usdc).toBeChecked();
  await expect(dialog.getByRole("checkbox", { name: t("strategies.trigger.native", { symbol: "ETH" }) })).not.toBeChecked();
  await expect(dialog.getByRole("button", { name: t("strategies.dialog.saveChanges") })).toBeDisabled();
});

test("the deposit tab keeps the QR and a compact fee summary on a shared surface", async ({ page }) => {
  const name = "Weekly rotation from ETH and USDC";
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/strategies");
  await page.getByRole("button", { name, exact: true }).click();
  const dialog = page.getByRole("dialog", { name });
  const height = await dialog.evaluate((el) => el.clientHeight);
  await dialog.getByRole("tab", { name: t("strategies.dialog.tabSettings") }).click();
  expect(await dialog.evaluate((el) => el.clientHeight)).toBe(height);
  await dialog.getByRole("tab", { name: t("strategies.dialog.tabDeposit") }).click();
  expect(await dialog.evaluate((el) => el.clientHeight)).toBe(height);
  const address = dialog.getByRole("region", { name: t("strategies.deposit.title") });
  const fees = dialog.getByRole("region", { name: t("strategies.fees.title") });
  const network = dialog.getByRole("heading", { name: t("strategies.deposit.onlyNetwork", { chain: "Ethereum" }) });
  const reserve = fees.getByText(t("strategies.fees.partReserve"), { exact: true });

  const addressBox = (await address.boundingBox())!;
  expect((await network.boundingBox())!.x).toBeGreaterThan(addressBox.x + addressBox.width);
  const viewport = await dialog.getByRole("tabpanel").evaluate((node) => {
    const body = node.parentElement!;
    return { y: body.getBoundingClientRect().top, h: body.clientHeight };
  });
  expect(Math.abs(addressBox.y + addressBox.height / 2 - (viewport.y + viewport.h / 2))).toBeLessThanOrEqual(2);
  await expect(address).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(address).toHaveAccessibleDescription(`${t("strategies.deposit.onlyNetwork", { chain: "Ethereum" })} ${t("strategies.deposit.lostWarning")}`);
  await expect(fees).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(fees.getByRole("heading", { level: 3, name: t("strategies.fees.title") })).toBeAttached();
  await expect(fees.getByText(t("strategies.fees.enough", { symbol: "ETH" }), { exact: true })).toBeVisible();
  await expect(fees.getByRole("meter")).toHaveCount(0);
  await expect(reserve).toBeHidden();
  await fees.locator("summary").press("Enter");
  await expect(reserve).toBeVisible();

  await page.setViewportSize({ width: 360, height: 740 });
  await expect(address.getByRole("img", { name: t("strategies.deposit.qr", { chain: "Ethereum" }) })).toBeVisible();
  for (const section of [address, fees]) {
    await expect.poll(() => section.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  }
});

test("the next-batch preview replaces the overview and returns keyboard focus to its trigger", async ({ page }) => {
  const name = "Weekly rotation from ETH and USDC";
  await page.goto("/strategies");
  await page.getByRole("button", { name, exact: true }).click();
  const dialog = page.getByRole("dialog", { name });
  const trigger = dialog.getByRole("button", { name: t("strategies.overview.previewNext") });
  const overview = dialog.getByRole("region", { name: t("strategies.overview.summary") });
  await trigger.press("Enter");
  const preview = dialog.getByRole("region", { name: t("strategies.overview.previewTitle") });
  const back = preview.getByRole("button", { name: t("common.back"), exact: true });
  await expect(back).toBeFocused();
  await expect(overview).toHaveCount(0);
  await expect(preview.getByText(t("strategies.preview.feeShare", { pct: "4.2%" }), { exact: true })).toBeVisible();
  await expect(preview.getByRole("region", { name: t("strategies.preview.delivery.title") })).toBeVisible();
  await expect(preview.getByText(t("strategies.preview.delivery.transactionsNote"), { exact: true })).toBeVisible();
  await expect(preview.getByRole("region", { name: t("strategies.preview.buys") }).getByRole("heading", { name: "AAVE", exact: true })).toBeVisible();
  await expect(preview.getByRole("alert")).toContainText("2.0%");

  await page.setViewportSize({ width: 360, height: 740 });
  await expect.poll(() => preview.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  await back.press("Enter");
  await expect(overview).toBeVisible();
  await expect(trigger).toBeFocused();
});

test("the deposit tab keeps the fee shortfall and top-up action visible with details closed", async ({ page }) => {
  const name = "Weekly rotation from ETH and USDC";
  await page.goto("/strategies?mock=lowgas");
  await page.getByRole("button", { name, exact: true }).click();
  const dialog = page.getByRole("dialog", { name });
  await dialog.getByRole("tab", { name: t("strategies.dialog.tabDeposit") }).click();
  const fees = dialog.getByRole("region", { name: t("strategies.fees.title") });
  await expect(fees.getByText(t("strategies.fees.notEnough", { symbol: "ETH" }))).toBeVisible();
  await expect(fees.getByText(t("strategies.fees.missing", { amount: "0.0049", symbol: "ETH" }))).toBeVisible();
  await fees.getByRole("button", { name: t("strategies.fees.topUp", { symbol: "ETH" }) }).click();
  await expect(dialog.getByRole("button", { name: t("explorer.copyAddress") })).toBeFocused();
});

test("editing a strategy shows one settings section at a time and keeps edits between sections", async ({ page }) => {
  await page.goto("/strategies");
  await page.getByRole("button", { name: NAME, exact: true }).click();
  const dialog = page.getByRole("dialog", { name: NAME });
  await dialog.getByRole("tab", { name: t("strategies.dialog.tabSettings") }).click();
  const navigation = dialog.getByRole("navigation", { name: t("strategies.form.sections") });
  const deposits = navigation.getByRole("button", { name: t("strategies.source.title"), exact: true });
  const costs = navigation.getByRole("button", { name: t("strategies.advanced.costs"), exact: true });
  const share = dialog.getByRole("textbox", { name: t("strategies.source.share") });
  await expect(deposits).toHaveAttribute("aria-current", "true");
  await expect(dialog.getByText(t("strategies.dialog.noUnsavedChanges"))).toBeVisible();
  const save = dialog.getByRole("button", { name: t("strategies.dialog.saveChanges") });
  await expect(save).toBeDisabled();
  await expect(share).toBeVisible();
  await expect(dialog.getByRole("radiogroup", { name: t("strategies.fee.label") })).toHaveCount(0);

  await share.fill("42");
  await costs.press("Enter");
  await expect(costs).toHaveAttribute("aria-current", "true");
  await expect(dialog.getByRole("region", { name: t("strategies.advanced.costs") })).toBeFocused();
  await expect(share).toHaveCount(0);
  await expect(dialog.getByRole("radiogroup", { name: t("strategies.fee.label") })).toBeVisible();
  await navigation.getByRole("button", { name: `${t("strategies.source.title")}, ${t("strategies.form.edited")}` }).click();
  await expect(share).toHaveValue("42");

  await share.fill("101");
  await costs.click();
  await save.click();
  await expect(navigation.getByRole("button", { name: `${t("strategies.source.title")}, ${t("strategies.form.hasError")}` })).toHaveAttribute(
    "aria-current",
    "true",
  );
  await expect(share).toBeFocused();
});

test("the settings list marks an edited group; closing keeps the edit as a draft and Discard drops it", async ({ page }) => {
  await page.goto("/strategies");
  await page.getByRole("button", { name: NAME, exact: true }).click();
  const dialog = page.getByRole("dialog", { name: NAME });
  await dialog.getByRole("tab", { name: t("strategies.dialog.tabSettings") }).click();
  const sections = dialog.getByRole("navigation", { name: t("strategies.form.sections") });
  const deposits = sections.getByRole("button", { name: t("strategies.source.title"), exact: true });
  await expect(deposits).toBeVisible();

  await dialog.getByRole("textbox", { name: t("strategies.source.share") }).fill("40");
  await expect(sections.getByRole("button", { name: `${t("strategies.source.title")}, ${t("strategies.form.edited")}` })).toBeVisible();
  await expect(dialog.getByText(t("drafts.saved"))).toBeVisible();

  // Kept as a draft: closing does not ask.
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  await page.getByRole("button", { name: NAME, exact: true }).click();
  await dialog.getByRole("tab", { name: t("strategies.dialog.tabSettings") }).click();
  await expect(dialog.getByRole("textbox", { name: t("strategies.source.share") })).toHaveValue("40");

  await dialog.getByRole("button", { name: t("drafts.discard"), exact: true }).click();
  const discard = page.getByRole("alertdialog", { name: t("drafts.discardTitle") });
  await discard.getByRole("button", { name: t("strategies.dialog.keepEditing") }).click();
  await expect(dialog.getByRole("textbox", { name: t("strategies.source.share") })).toHaveValue("40");

  await dialog.getByRole("button", { name: t("drafts.discard"), exact: true }).click();
  await discard.getByRole("button", { name: t("drafts.discard") }).click();
  await expect(dialog.getByRole("textbox", { name: t("strategies.source.share") })).toHaveValue("50");
  await expect(deposits).toBeVisible();
});

test("a new strategy saved without a basket marks What to buy and the list jumps to it", async ({ page }) => {
  await page.goto("/strategies");
  await page
    .getByRole("button", { name: t("home.brief.newStrategy") })
    .first()
    .click();
  const dialog = page.getByRole("dialog", { name: t("strategies.dialog.newTitle") });
  await createStrategy(dialog);
  // The first group with a problem opens by itself, and the list marks it.
  const sections = dialog.getByRole("navigation", { name: t("strategies.form.sections") });
  const buy = sections.getByRole("button", { name: `${t("strategies.allocation.title")}, ${t("strategies.form.hasError")}` });
  await expect(buy).toHaveAttribute("aria-current", "true");
  await expect(dialog.getByRole("combobox", { name: new RegExp(`^${t("strategies.allocation.basket")}`) })).toBeInViewport();
});

test.describe("where a new strategy sends its purchases", () => {
  const open = async (page: Page) => {
    await page.goto("/strategies");
    await page
      .getByRole("button", { name: t("home.brief.newStrategy") })
      .first()
      .click();
    const dialog = page.getByRole("dialog", { name: t("strategies.dialog.newTitle") });
    await dialog.getByRole("textbox", { name: t("strategies.advanced.name") }).fill(CREATED);
    return dialog;
  };
  const CREATED = "E2E destination";
  /** The rules of the strategy the test created, on its card. */
  const created = (page: Page) =>
    page
      .locator("[data-slot=card]")
      .filter({ has: page.getByRole("button", { name: CREATED, exact: true }) })
      .getByRole("list", { name: t("strategies.cards.rules") });
  const modes = (dialog: Locator) => dialog.getByRole("radiogroup", { name: t("strategies.destination.aria") });

  test("defaults to sending to an address and refuses Save until one is picked", async ({ page }) => {
    const dialog = await open(page);
    await chooseStrategySection(dialog, "destination");
    await expect(modes(dialog).getByRole("radio", { name: t("strategies.destination.forwardShort") })).toBeChecked();
    const picker = dialog.getByRole("combobox", { name: t("strategies.destination.sendTo") });
    await expect(picker).toHaveText(t("strategies.destination.choose"));

    await chooseStrategySection(dialog, "allocation");
    await dialog.getByRole("combobox", { name: new RegExp(`^${t("strategies.allocation.basket")}`) }).click();
    await page.getByRole("option", { name: /^Blue chips/ }).click();
    // Save opens the group with the problem and focuses its field.
    await createStrategy(dialog);
    await expect(dialog.getByText(t("strategies.errors.forward"))).toBeVisible();
    await expect(picker).toBeFocused();
    await expect(picker).toHaveAttribute("aria-invalid", "true");
    await expect(page.getByText(t("strategies.dialog.created"))).toBeHidden();
  });

  /** Leaves a new-strategy draft, then rewrites its values the way an older session could have left them. */
  const leaveDraft = async (page: Page, values: Record<string, string>) => {
    const dialog = await open(page);
    await expect(dialog.getByText(t("drafts.saved"))).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await page.evaluate((patch) => {
      for (const key of Object.keys(localStorage).filter((k) => k.endsWith(":strategy:new"))) {
        const record = JSON.parse(localStorage.getItem(key) ?? "{}") as { values: Record<string, unknown> };
        localStorage.setItem(key, JSON.stringify({ ...record, values: { ...record.values, ...patch } }));
      }
    }, values);
    await page
      .getByRole("button", { name: t("home.brief.newStrategy") })
      .first()
      .click();
    await expect(dialog.getByRole("textbox", { name: t("strategies.advanced.name") })).toHaveValue(CREATED);
    return dialog;
  };
  const COLD = "0x5ad3b8e1c72f94a06db3e5c1f8a790d24b6c3e1f";

  test("an address a draft picked on a network that is off now is dropped, and Save waits for a new one", async ({ page }) => {
    // Sepolia is turned off in the mock: the strategy lands on Ethereum, the address stays behind.
    const dialog = await leaveDraft(page, { addressMode: "new", newChain: "sepolia", basketId: "b_blue", destMode: "forward", forwardTo: COLD });
    await chooseStrategySection(dialog, "destination");
    const picker = dialog.getByRole("combobox", { name: t("strategies.destination.sendTo") });
    await expect(picker).toHaveText(t("strategies.destination.choose"));
    await createStrategy(dialog);
    await expect(dialog.getByText(t("strategies.errors.forward"))).toBeVisible();
    await expect(picker).toBeFocused();
    await expect(page.getByText(t("strategies.dialog.created"))).toBeHidden();
  });

  test("an address that is not saved for the strategy's network blocks Save", async ({ page }) => {
    const dialog = await leaveDraft(page, {
      addressMode: "new",
      newChain: "ethereum",
      basketId: "b_blue",
      destMode: "forward",
      forwardTo: "0x1111111111111111111111111111111111111111",
    });
    const picker = dialog.getByRole("combobox", { name: t("strategies.destination.sendTo") });
    await createStrategy(dialog);
    await expect(dialog.getByText(t("strategies.errors.forwardChain"))).toBeVisible();
    await expect(picker).toBeFocused();
    await expect(page.getByText(t("strategies.dialog.created"))).toBeHidden();
  });

  test("an address picked from the book is sent with the strategy", async ({ page }) => {
    const dialog = await open(page);
    await chooseStrategySection(dialog, "allocation");
    await dialog.getByRole("combobox", { name: new RegExp(`^${t("strategies.allocation.basket")}`) }).click();
    await page.getByRole("option", { name: /^Blue chips/ }).click();
    await chooseStrategySection(dialog, "destination");
    const picker = dialog.getByRole("combobox", { name: t("strategies.destination.sendTo") });
    await picker.click();
    // Only the addresses of the strategy's chain, and the way to add one.
    await expect(page.getByRole("option", { name: /^BNB hardware wallet/ })).toHaveCount(0);
    await expect(page.getByRole("option", { name: t("strategies.destination.addNew") })).toBeVisible();
    await page.getByRole("option", { name: /^Exchange deposit/ }).click();
    await expect(picker).toContainText("Exchange deposit");

    await createStrategy(dialog);
    await expect(page.getByText(t("strategies.dialog.created"))).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(created(page)).toContainText(`${t("strategies.destination.sendTo")} Exchange deposit`);
  });

  test("keeping purchases in the wallet is the explicit alternative", async ({ page }) => {
    const dialog = await open(page);
    await chooseStrategySection(dialog, "allocation");
    await dialog.getByRole("combobox", { name: new RegExp(`^${t("strategies.allocation.basket")}`) }).click();
    await page.getByRole("option", { name: /^Blue chips/ }).click();
    await chooseStrategySection(dialog, "destination");
    const delivery = dialog.getByRole("radiogroup", { name: t("strategies.destination.delivery.aria") });
    await expect(delivery).toBeVisible();
    await modes(dialog)
      .getByRole("radio", { name: t("strategies.destination.holdShort") })
      .click();
    await expect(dialog.getByRole("combobox", { name: t("strategies.destination.sendTo") })).toBeHidden();
    // The delivery way only exists for an address.
    await expect(delivery).toBeHidden();

    await createStrategy(dialog);
    await expect(page.getByText(t("strategies.dialog.created"))).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(created(page)).toContainText(t("strategies.destination.hold"));
  });
});

test("reset keeps focus in the active section and preserves the fee level chosen elsewhere", async ({ page }) => {
  await page.goto("/strategies");
  await page.getByRole("button", { name: NAME, exact: true }).click();
  const dialog = page.getByRole("dialog", { name: NAME });
  await dialog.getByRole("tab", { name: t("strategies.dialog.tabSettings") }).click();
  const navigation = dialog.getByRole("navigation", { name: t("strategies.form.sections") });
  const costs = navigation.getByRole("button", { name: new RegExp(`^${t("strategies.advanced.costs")}`) });
  await costs.click();
  const level = dialog.getByRole("radiogroup", { name: t("strategies.fee.label") });
  await expect(level.getByRole("radio", { name: t("strategies.fee.economy") })).toBeChecked();
  await level.getByRole("radio", { name: t("strategies.fee.fast") }).click();
  await expect(costs).toHaveAccessibleName(`${t("strategies.advanced.costs")}, ${t("strategies.form.edited")}`);
  await navigation.getByRole("button", { name: new RegExp(`^${t("strategies.advanced.protection")}`) }).click();
  await expect(level).toHaveCount(0);
  const protection = dialog.getByRole("region", { name: t("strategies.advanced.protection") });
  const slippage = protection.getByRole("textbox", { name: t("strategies.costs.slippage") });
  await slippage.fill("2.75");
  const reset = protection.getByRole("button", { name: t("strategies.settings.reset") });
  await reset.press("Enter");
  await expect(reset).toHaveCount(0);
  await expect(slippage).not.toHaveValue("2.75");
  await expect(protection).toBeFocused();
  await costs.click();
  await expect(level.getByRole("radio", { name: t("strategies.fee.fast") })).toBeChecked();
});

test("a protection mode fills the limits in, and a number changed by hand is the owner's own", async ({ page }) => {
  await page.goto("/strategies");
  await page.getByRole("button", { name: NAME, exact: true }).click();
  const dialog = page.getByRole("dialog", { name: NAME });
  await dialog.getByRole("tab", { name: t("strategies.dialog.tabSettings") }).click();
  await dialog
    .getByRole("navigation", { name: t("strategies.form.sections") })
    .getByRole("button", { name: new RegExp(`^${t("strategies.advanced.protection")}`) })
    .click();
  const mode = dialog.getByRole("radiogroup", { name: t("strategies.protection.label") });
  await mode.getByRole("radio", { name: t("strategies.protection.mode.careful") }).click();
  await expect(mode.getByRole("radio", { name: t("strategies.protection.mode.careful") })).toBeChecked();
  const slippage = dialog.getByRole("textbox", { name: t("strategies.costs.slippage") });
  await expect(slippage).toHaveValue("0.5");
  await expect(dialog.getByRole("textbox", { name: t("strategies.costs.retryMinutes") })).toHaveValue("10");
  await slippage.fill("0.7");
  await expect(dialog.getByText(t("strategies.protection.help.custom"))).toBeVisible();
  await expect(mode.getByRole("radio", { checked: true })).toHaveCount(0);
});

test("a single strategy previews the estimated split and keeps controls usable on mobile", async ({ page }) => {
  await page.goto("/strategies?mock=strategies-1");
  const split = page.getByRole("list", { name: t("strategies.overview.estimate") });
  await expect(split).toBeVisible();
  await expect(page.getByRole("heading", { name: t("strategies.cards.lastBuys") })).toBeVisible();
  await page.setViewportSize({ width: 360, height: 800 });
  await expect(split).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
  await page.getByRole("button", { name: t("strategies.card.edit"), exact: true }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
});
