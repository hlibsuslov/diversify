import type { Page } from "@playwright/test";
import { basketRow, setWeight, weightOf } from "../support/basket.ts";
import { chooseStrategySection, goTo } from "../support/app.ts";
import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

// Unsaved edits of a strategy or a basket are kept as a draft in the browser: they survive closing the window, other pages and a
// reload, come back marked as a draft, can be discarded, and reach the server only through Save.

const STRATEGY = "Forward blue chips to cold storage"; // s_fwd: Ethereum, Blue chips, 10% of the shared wallet
const BASKET = "Stocks and blue chips"; // b_mix: TSLAx 30%, AAPLon 20%, LINK 50%

type Writes = { __writes: string[] };

/**
 * Records every request that changes something, from now on (the mock API lives in the page and answers through fetch). The
 * previews, the liquidity look and the placement are POSTs that only read.
 */
async function recordWrites(page: Page) {
  // The mock installs itself once the app has loaded; wrap it, not the browser's own fetch.
  await page.waitForFunction(() => window.fetch.toString().includes("/api/"));
  await page.evaluate(() => {
    const w = window as unknown as Writes;
    w.__writes = [];
    const original = window.fetch;
    window.fetch = (input, init) => {
      const method = init?.method ?? "GET";
      const url = String(input);
      if (method !== "GET" && !/\/(next-split|preview|liquidity|placement)$/.test(url)) w.__writes.push(`${method} ${url}`);
      return original(input, init);
    };
  });
}
const writes = (page: Page) => page.evaluate(() => (window as unknown as Writes).__writes);

/** The strategy as the server has it. */
const serverStrategy = (page: Page) =>
  page.evaluate(async () => {
    const list = (await (await fetch("/api/strategies")).json()) as { id: string; percentBps: number; allocation: { mode: string; basketId?: string } }[];
    const s = list.find((x) => x.id === "s_fwd");
    return { percentBps: s?.percentBps, basketId: s?.allocation.basketId };
  });

async function openStrategySettings(page: Page) {
  await page.getByRole("button", { name: STRATEGY, exact: true }).click();
  const dialog = page.getByRole("dialog", { name: STRATEGY });
  await dialog.getByRole("tab", { name: t("strategies.dialog.tabSettings") }).click();
  return dialog;
}

const basketSelect = (dialog: ReturnType<Page["getByRole"]>) => dialog.getByRole("combobox", { name: new RegExp(`^${t("strategies.allocation.basket")}`) });

test("a strategy draft survives a trip to Connections, stays apart from the live settings, and Save applies exactly it", async ({ page }) => {
  await page.goto("/strategies");
  await recordWrites(page);
  const dialog = await openStrategySettings(page);

  await test.step("edit the basket and the share, then leave", async () => {
    await chooseStrategySection(dialog, "allocation");
    await basketSelect(dialog).click();
    await page.getByRole("option", { name: "DeFi core" }).click();
    await chooseStrategySection(dialog, "source");
    await dialog.getByRole("textbox", { name: t("strategies.source.share") }).fill("12");
    await expect(dialog.getByText(t("drafts.saved"))).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await goTo(page, "settings");
    await page
      .getByRole("link", { name: t("settings.shell.pages.connections") })
      .first()
      .click();
    await expect(page).toHaveURL(/\/settings\/connections$/);
  });

  await test.step("nothing reached the server", async () => {
    expect(await writes(page)).toEqual([]);
    expect(await serverStrategy(page)).toEqual({ percentBps: 1000, basketId: "b_blue" });
  });

  await test.step("back in the same strategy: the draft is restored and marked as differing", async () => {
    await goTo(page, "strategies");
    await page.getByRole("button", { name: STRATEGY, exact: true }).click();
    await expect(dialog.getByRole("tab", { name: new RegExp(t("drafts.tabMark")) })).toBeVisible();
    await dialog.getByRole("tab", { name: t("strategies.dialog.tabSettings") }).click();
    await expect(dialog.getByText(t("drafts.restored"))).toBeVisible();
    await expect(dialog.getByText(t("drafts.differs"))).toBeVisible();
    await expect(dialog.getByRole("textbox", { name: t("strategies.source.share") })).toHaveValue("12");
    const sections = dialog.getByRole("navigation", { name: t("strategies.form.sections") });
    await expect(sections.getByRole("button", { name: `${t("strategies.allocation.title")}, ${t("strategies.form.edited")}` })).toBeVisible();
    await chooseStrategySection(dialog, "allocation");
    await expect(basketSelect(dialog)).toContainText("DeFi core");
  });

  await test.step("Save sends that version once and the draft is gone", async () => {
    const save = dialog.getByRole("button", { name: t("strategies.dialog.saveChanges") });
    await save.dblclick();
    await expect(page.getByText(t("strategies.dialog.updated"))).toBeVisible();
    expect((await writes(page)).filter((w) => w.startsWith("PUT ") && w.includes("/strategies/s_fwd"))).toHaveLength(1);
    expect(await serverStrategy(page)).toEqual({ percentBps: 1200, basketId: "b_defi" });
    const again = await openStrategySettings(page);
    await expect(again.getByText(t("drafts.restored"))).toHaveCount(0);
    await chooseStrategySection(again, "allocation");
    await expect(basketSelect(again)).toContainText("DeFi core");
  });
});

test("discarding a restored strategy draft changes nothing on the server", async ({ page }) => {
  await page.goto("/strategies");
  await recordWrites(page);
  let dialog = await openStrategySettings(page);
  await dialog.getByRole("textbox", { name: t("strategies.source.share") }).fill("33");
  await expect(dialog.getByText(t("drafts.saved"))).toBeVisible();
  await dialog
    .getByRole("button", { name: t("common.close") })
    .filter({ hasText: t("common.close") })
    .click();
  await expect(dialog).toBeHidden();

  dialog = await openStrategySettings(page);
  await dialog.getByRole("button", { name: t("drafts.discard"), exact: true }).click();
  await page
    .getByRole("alertdialog", { name: t("drafts.discardTitle") })
    .getByRole("button", { name: t("drafts.discard") })
    .click();
  await expect(dialog.getByRole("textbox", { name: t("strategies.source.share") })).toHaveValue("10");
  await expect(dialog.getByText(t("drafts.restored"))).toHaveCount(0);
  await page.keyboard.press("Escape");
  expect(await writes(page)).toEqual([]);
  dialog = await openStrategySettings(page);
  await expect(dialog.getByRole("textbox", { name: t("strategies.source.share") })).toHaveValue("10");
});

test("a draft made before the strategy last changed is offered, not applied", async ({ page }) => {
  await page.goto("/strategies");
  let dialog = await openStrategySettings(page);
  await dialog.getByRole("textbox", { name: t("strategies.source.share") }).fill("44");
  await expect(dialog.getByText(t("drafts.saved"))).toBeVisible();
  await page.keyboard.press("Escape");
  // The saved version moves on: stand-in for a save from elsewhere (another tab or device).
  await page.evaluate(() => {
    for (const key of Object.keys(localStorage).filter((k) => k.endsWith(":strategy:s_fwd"))) {
      const record = JSON.parse(localStorage.getItem(key) ?? "{}") as { base: string };
      localStorage.setItem(key, JSON.stringify({ ...record, base: "older" }));
    }
  });

  dialog = await openStrategySettings(page);
  const share = dialog.getByRole("textbox", { name: t("strategies.source.share") });
  await expect(dialog.getByText(t("drafts.stale"))).toBeVisible();
  await expect(share).toHaveValue("10");
  await dialog.getByRole("button", { name: t("drafts.use") }).click();
  await expect(share).toHaveValue("44");
  await expect(dialog.getByText(t("drafts.stale"))).toHaveCount(0);
});

test("a draft that changes where the money goes is offered with a line saying so, not filled in", async ({ page }) => {
  await page.goto("/strategies");
  let dialog = await openStrategySettings(page);
  const modes = () => dialog.getByRole("radiogroup", { name: t("strategies.destination.aria") });
  await chooseStrategySection(dialog, "destination");
  await modes()
    .getByRole("radio", { name: t("strategies.destination.holdShort") })
    .click();
  await expect(dialog.getByText(t("drafts.saved"))).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  dialog = await openStrategySettings(page);
  await expect(dialog.getByText(t("drafts.found"))).toBeVisible();
  await expect(dialog.getByText(t("drafts.routing"))).toBeVisible();
  await expect(dialog.getByText(t("drafts.restored"))).toHaveCount(0);
  // The form still shows the saved destination until the person takes the draft.
  await chooseStrategySection(dialog, "destination");
  await expect(modes().getByRole("radio", { name: t("strategies.destination.forwardShort") })).toBeChecked();
  await expect(dialog.getByRole("combobox", { name: t("strategies.destination.sendTo") })).toContainText("Cold storage");
  await dialog.getByRole("button", { name: t("drafts.use") }).click();
  await expect(modes().getByRole("radio", { name: t("strategies.destination.holdShort") })).toBeChecked();
  await expect(dialog.getByText(t("drafts.routing"))).toHaveCount(0);
});

test("a basket draft survives a reload; Save applies it and only it, the strategy draft stays a draft", async ({ page }) => {
  await page.goto("/strategies");
  await recordWrites(page);

  await test.step("a strategy edit is left as a draft", async () => {
    const dialog = await openStrategySettings(page);
    await dialog.getByRole("textbox", { name: t("strategies.source.share") }).fill("15");
    await expect(dialog.getByText(t("drafts.saved"))).toBeVisible();
    await page.keyboard.press("Escape");
  });

  const editor = page.getByRole("dialog", { name: t("baskets.dialog.editTitle") });
  await test.step("two basket weights change, then the page reloads", async () => {
    await page.goto("/strategies/baskets");
    await page.getByRole("button", { name: t("baskets.card.edit", { name: BASKET }) }).click();
    await setWeight(editor, 1, "40");
    await setWeight(editor, 2, "35");
    await expect(weightOf(editor, 3)).toHaveValue("25");
    await expect(editor.getByText(t("drafts.saved"))).toBeVisible();
    await editor
      .getByRole("button", { name: t("common.close") })
      .filter({ hasText: t("common.close") })
      .click();
    await expect(editor).toBeHidden();
    await goTo(page, "wallets");
    await page.reload();
  });

  await test.step("the basket card says draft; the editor comes back as it was left", async () => {
    await page.goto("/strategies/baskets");
    await recordWrites(page);
    await expect(page.getByText(t("drafts.badge"), { exact: true })).toBeVisible();
    await page.getByRole("button", { name: t("baskets.card.edit", { name: BASKET }) }).click();
    await expect(editor.getByText(t("drafts.restored"))).toBeVisible();
    await expect(weightOf(editor, 1)).toHaveValue("40");
    await expect(weightOf(editor, 2)).toHaveValue("35");
    await expect(weightOf(editor, 3)).toHaveValue("25");
    await editor.getByRole("button", { name: t("baskets.dialog.save") }).click();
    await expect(editor).toBeHidden();
    await expect(page.getByRole("img", { name: t("baskets.bar.weights", { list: "40.0%, 35.0%, 25.0%" }) })).toBeVisible();
    await expect(page.getByText(t("drafts.badge"), { exact: true })).toHaveCount(0);
  });

  await test.step("only the basket was saved; the strategy draft is still waiting", async () => {
    expect(await writes(page)).toEqual(["PUT /api/baskets/b_mix"]);
    await goTo(page, "strategies");
    expect(await serverStrategy(page)).toEqual({ percentBps: 1000, basketId: "b_blue" });
    const dialog = await openStrategySettings(page);
    await expect(dialog.getByText(t("drafts.restored"))).toBeVisible();
    await expect(dialog.getByRole("textbox", { name: t("strategies.source.share") })).toHaveValue("15");
  });
});

test("a basket opened from the catalog with a token offers the old new-basket draft instead of replacing it", async ({ page }) => {
  await page.goto("/strategies/baskets");
  await page
    .getByRole("button", { name: t("baskets.page.newBasket") })
    .first()
    .click();
  const editor = page.getByRole("dialog", { name: t("baskets.dialog.newTitle") });
  await editor.getByRole("textbox", { name: t("baskets.dialog.name") }).fill("Half-done basket");
  await expect(editor.getByText(t("drafts.saved"))).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(editor).toBeHidden();

  // Same new-basket slot, but opened with a token: the person decides.
  await page.goto("/strategies/baskets?new=1&chain=ethereum&token=0x514910771af9ca656af840dff83e8264ecf986ca");
  await expect(editor.getByText(t("drafts.found"))).toBeVisible();
  await expect(editor.getByRole("textbox", { name: t("baskets.dialog.name") })).toHaveValue("");
  await editor.getByRole("button", { name: t("drafts.discard") }).click();
  await expect(editor.getByText(t("drafts.found"))).toHaveCount(0);
  await expect(basketRow(editor, 1).getByRole("combobox")).toContainText("LINK");
});
