import type { Page } from "@playwright/test";
import { SETTINGS_PAGES } from "../../src/features/settings/settings-map.ts";
import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";

/**
 * The frame of Settings on the dev mock: the sidebar and the overview, the addresses from before the redesign, the search and
 * its keys, and the one leave guard that every way out of a page with unsaved values goes through.
 */

const sidebar = (page: Page) => page.getByRole("navigation", { name: t("settings.nav.label") });
const content = (page: Page) => page.locator("[data-settings-content]");
const search = (page: Page) => page.getByRole("dialog", { name: t("settings.shell.search.placeholder") });
const saveBar = (page: Page) => page.getByRole("region", { name: t("settings.form.unsaved") });
const leaveDialog = (page: Page) => page.getByRole("alertdialog", { name: t("settings.save.leaveTitle") });

test("settings: the sidebar holds every page, marks the current one, and a new page starts at its title", async ({ page }) => {
  await page.goto("/settings");
  await expect(page.getByRole("heading", { level: 1, name: t("nav.settings") })).toBeVisible();
  await expect(sidebar(page).getByRole("link")).toHaveCount(SETTINGS_PAGES.length);
  await expect(sidebar(page).getByRole("link", { name: t("settings.shell.pages.overview") })).toHaveAttribute("aria-current", "page");
  await expect(sidebar(page).getByRole("link", { name: t("settings.shell.pages.trading") })).not.toContainText(t("mode.paperTag"));

  for (const def of SETTINGS_PAGES.filter((p) => p.group !== null)) {
    const link = sidebar(page).getByRole("link", { name: t(def.label) });
    await link.click();
    await expect(page).toHaveURL(new RegExp(`${def.to}$`));
    await expect(link).toHaveAttribute("aria-current", "page");
    const title = page.getByRole("heading", { level: 1, name: t(def.label) });
    await expect(title).toBeVisible();
    await expect(title).toBeFocused();
  }
});

test("settings: Security is the same page under Settings and under Wallets", async ({ page }) => {
  await page.goto("/settings/security");
  await expect(page.getByRole("heading", { level: 1, name: t("settings.nav.security") })).toBeVisible();
  await expect(page.getByRole("region", { name: t("wallets.security.recoveryTitle") })).toBeVisible();
  await expect(sidebar(page)).toBeVisible();
  await page.goto("/wallets/security");
  await expect(page.getByRole("region", { name: t("wallets.security.recoveryTitle") })).toBeVisible();
  await expect(sidebar(page)).toHaveCount(0);
});

test("settings: an address from before the redesign lands on the setting it named", async ({ page }) => {
  const moved: [from: string, to: RegExp, section: string][] = [
    ["/settings#limits", /\/settings\/trading#limits$/, "#limits"],
    ["/settings#gas", /\/settings\/trading#gas$/, "#gas"],
    ["/settings#trading-mode", /\/settings\/trading#trading-mode$/, "#trading-mode"],
    ["/settings#stock-buying", /\/settings\/buying#stock-buying$/, "#stock-buying"],
    ["/settings#venues", /\/settings\/buying#venues$/, "#venues"],
    ["/settings#cross-chain", /\/settings\/cross-chain#cross-chain$/, "#cross-chain"],
    ["/settings/advanced", /\/settings\/deposits$/, "#deposits"],
    ["/settings/advanced#confirmations", /\/settings\/deposits#confirmations$/, "#confirmations"],
    ["/settings/advanced#test-tools", /\/settings\/deposits#test-tools$/, "#test-tools"],
  ];
  for (const [from, to, section] of moved) {
    await page.goto(from);
    await expect(page, from).toHaveURL(to);
    await expect(page.locator(section), from).toBeInViewport();
  }
  // The fee a waiting sum asks for travels with the link and is filled in, not saved.
  await page.goto("/settings?bridgeFee=1.2&for=40#cross-chain");
  await expect(page).toHaveURL(/\/settings\/cross-chain\?bridgeFee=1\.2&for=40#cross-chain$/);
  await expect(page.locator("#cc-fee")).toHaveValue("1.2");
  await expect(saveBar(page)).toBeVisible();
  // An address that never existed is the overview.
  await page.goto("/settings/nowhere");
  await expect(page).toHaveURL(/\/settings$/);
});

test("settings overview: read-only state; nothing is called a fault unless the data proves it", async ({ page }) => {
  await page.goto("/settings?mock=nodes-ok");
  const attention = page.getByRole("region", { name: t("settings.shell.attention.title") });
  const asked = (what: "run" | "spend" | "reach") => content(page).getByRole("region", { name: t(`settings.shell.ask.${what}`) });
  const nodes = asked("reach").getByRole("link", { name: new RegExp(`^${t("settings.connections.rpcTitle")}`) });
  await test.step("nothing wrong: no attention block at all, Telegram not connected is only a hint", async () => {
    // First the answer in a sentence, then the four things that decide it, each a way to its setting.
    await expect(content(page)).toContainText(`${t("settings.shell.verdict.paper")} ${t("settings.shell.verdict.clear")}`);
    await expect(asked("run").getByRole("link")).toHaveCount(4);
    await expect(asked("run")).toContainText(t("settings.shell.strip.running", { running: 5, total: 7 }));
    await expect(nodes).toContainText(t("settings.shell.overview.answering", { ok: 3, total: 3 }));
    const limits = asked("spend").getByRole("link", { name: new RegExp(`^${t("settings.shell.line.buys")}`) });
    await expect(limits).toContainText(t("settings.shell.line.perSwap", { usd: "$5,000.00" }));
    await expect(limits).toContainText(t("settings.shell.line.dayNoLimit"));
    await expect(limits).toHaveAttribute("href", "/settings/trading#limits");
    await expect(attention).toHaveCount(0);
    await expect(asked("reach").getByRole("link", { name: /^Telegram/ })).toContainText(t("settings.shell.overview.tgOff"));
    // Nothing on the overview changes a setting.
    await expect(content(page).getByRole("switch")).toHaveCount(0);
    await expect(content(page).getByRole("textbox")).toHaveCount(0);
  });

  await test.step("a node that doesn't answer is named, by the health the panel already asks for", async () => {
    await page.goto("/settings");
    await expect(attention.getByRole("listitem")).toHaveCount(2);
    await expect(attention.getByRole("link", { name: new RegExp(t("settings.shell.attention.relayKey")) })).toHaveAttribute(
      "href",
      "/settings/connections#keys",
    );
    await expect(attention).toContainText(t("settings.shell.attention.nodeDown", { chain: "BNB Smart Chain" }));
    await expect(content(page)).not.toContainText(t("settings.shell.verdict.clear"));
    await expect(nodes).toContainText(t("settings.shell.overview.answering", { ok: 2, total: 3 }));
    await expect(sidebar(page).getByRole("link", { name: t("settings.shell.pages.connections") })).toContainText(t("settings.shell.tone.warning"));
  });

  await test.step("the emergency stop is on: it is the first thing said, and it leads to its row", async () => {
    await page.goto("/settings?mock=kill");
    await expect(content(page)).toContainText(t("settings.shell.verdict.stopped"));
    await expect(attention.getByRole("listitem").first()).toContainText(t("settings.shell.attention.stopOn"));
    await expect(sidebar(page).getByRole("link", { name: t("settings.shell.pages.trading") })).toContainText(t("settings.shell.tone.danger"));
    await attention.getByRole("link", { name: new RegExp(t("settings.shell.attention.stopOn")) }).click();
    await expect(page).toHaveURL(/\/settings\/trading\?mock=kill#emergency-stop$|\/settings\/trading#emergency-stop$/);
    const row = page.locator("#emergency-stop");
    await expect(row).toBeInViewport();
    await expect(row).toContainText(t("settings.shell.stop.on"));
    // The row only opens the confirmation the banner and the account menu open; cancelling sends nothing.
    await row.getByRole("button", { name: t("settings.shell.stop.resume") }).click();
    const dialog = page.getByRole("alertdialog", { name: t("killSwitch.resumeTitle") });
    await dialog.getByRole("button", { name: t("common.cancel") }).click();
    await expect(row).toContainText(t("settings.shell.stop.on"));
  });
});

test("settings overview: a request without an answer is 'couldn't check', never fine", async ({ page }) => {
  await page.goto("/settings?mock=error");
  const failure = content(page)
    .getByRole("alert")
    .filter({ hasText: t("common.couldNotLoad") });
  await expect(failure).toBeVisible({ timeout: 15_000 });
  await expect(failure).toContainText(t("settings.shell.pages.trading"));
  await expect(content(page)).toContainText(t("settings.shell.verdict.unknown"));
  await expect(content(page)).not.toContainText(t("settings.shell.verdict.clear"));
  const stop = content(page).getByRole("link", { name: new RegExp(`^${t("settings.shell.stop.title")}`) });
  await expect(stop).toContainText(t("settings.shell.tone.unchecked"));
  await expect(stop).not.toContainText(t("settings.shell.stop.off"));
  await expect(page.getByRole("region", { name: t("settings.shell.attention.title") })).toHaveCount(0);
  await expect(sidebar(page).getByRole("link", { name: t("settings.shell.pages.trading") })).toContainText(t("settings.shell.tone.unchecked"));
});

test("mode & limits: the limits and the gas reserve are saved apart, each says what it was, and 'Saved' appears only after a save", async ({ page }) => {
  await page.goto("/settings/trading");
  const limits = page.getByRole("region", { name: t("settings.form.limitsTitle") });
  const gas = page.locator("#gas");
  const maxSwap = limits.getByLabel(t("settings.form.maxSwap"));
  const eth = gas.getByRole("textbox", { name: t("settings.form.gasReserveFor", { chain: "Ethereum" }) });
  // Nothing was saved in this visit yet.
  await expect(limits.getByRole("status")).toHaveCount(0);

  await maxSwap.fill("2500");
  await expect(limits).toContainText(t("settings.shell.save.was", { value: "$5,000.00" }));
  await eth.fill("0.002");
  await expect(gas).toContainText(t("settings.shell.save.was", { value: "0.0005 ETH" }));
  await expect(saveBar(page)).toHaveCount(2);

  // Saving the limits leaves the gas group as typed, still unsaved.
  await limits.getByRole("button", { name: t("settings.form.save") }).click();
  await expect(page.getByText(t("settings.form.saved"), { exact: true })).toBeVisible();
  await expect(maxSwap).toHaveValue("2500");
  await expect(limits.getByRole("status")).toContainText(/\d{1,2}:\d{2}/);
  await expect(saveBar(page)).toHaveCount(1);
  await expect(eth).toHaveValue("0.002");
  await expect(gas.getByRole("status")).toHaveCount(0);

  await gas.getByRole("button", { name: t("settings.form.discard") }).click();
  await expect(eth).toHaveValue("0.0005");
  await expect(saveBar(page)).toHaveCount(0);
  // The saved limit is what the overview reads.
  await sidebar(page)
    .getByRole("link", { name: t("settings.shell.pages.overview") })
    .click();
  await expect(content(page).getByRole("link", { name: new RegExp(`^${t("settings.shell.line.buys")}`) })).toContainText("$2,500.00");
});

test("settings search: / and Ctrl+K open it, typing in a field does not, and it finds a setting by other words", async ({ page }) => {
  await page.goto("/settings/trading");
  const maxSwap = page.getByLabel(t("settings.form.maxSwap"));
  await expect(maxSwap).toBeVisible();

  await test.step("a slash typed into a field is just a slash", async () => {
    await maxSwap.focus();
    await page.keyboard.press("/");
    await expect(search(page)).toHaveCount(0);
    await page
      .getByRole("region", { name: t("settings.form.limitsTitle") })
      .getByRole("button", { name: t("settings.form.discard") })
      .click();
  });

  await test.step("/ outside a field opens it; Escape closes it and nothing moved", async () => {
    await page.getByRole("heading", { level: 1 }).click();
    await page.keyboard.press("/");
    await expect(search(page)).toBeVisible();
    await expect(search(page).getByRole("combobox")).toBeFocused();
    await page.keyboard.press("Control+k");
    await expect(search(page)).toHaveCount(0);
    await page.keyboard.press("Control+k");
    await expect(search(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(search(page)).toHaveCount(0);
    await expect(page).toHaveURL(/\/settings\/trading$/);
  });

  await test.step("a word that is not in the name finds the section, Enter opens it", async () => {
    await page.keyboard.press("Control+k");
    await search(page).getByRole("combobox").fill("kyberswap");
    await expect(search(page).getByRole("option")).toHaveCount(1);
    await expect(search(page).getByRole("option")).toContainText(t("settings.venues.title"));
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/settings\/buying#venues$/);
    await expect(page.locator("#venues")).toBeInViewport();
  });

  await test.step("the button in the sidebar opens the same search; nothing matching says so", async () => {
    await page.getByRole("button", { name: t("settings.shell.search.placeholder") }).click();
    await search(page).getByRole("combobox").fill("zzzz");
    await expect(search(page)).toContainText(t("settings.shell.search.empty"));
    await page.keyboard.press("Escape");
  });
});

test("unsaved values: the sidebar, the search and the top bar all ask before leaving, and leaving sends nothing", async ({ page }) => {
  await page.goto("/settings/trading");
  const maxSwap = page.getByLabel(t("settings.form.maxSwap"));
  await maxSwap.fill("77");
  await expect(saveBar(page)).toBeVisible();

  await test.step("the search", async () => {
    await page.keyboard.press("Control+k");
    await search(page).getByRole("combobox").fill(t("settings.shell.pages.deposits"));
    await search(page).getByRole("option").first().click();
    await leaveDialog(page)
      .getByRole("button", { name: t("settings.save.stay") })
      .click();
    await expect(leaveDialog(page)).toHaveCount(0);
    await expect(page).toHaveURL(/\/settings\/trading$/);
    await expect(maxSwap).toHaveValue("77");
  });

  await test.step("a section on the same page is not leaving", async () => {
    await page.keyboard.press("Control+k");
    await search(page).getByRole("combobox").fill(t("settings.form.gasReserve"));
    await search(page).getByRole("option").first().click();
    await expect(leaveDialog(page)).toHaveCount(0);
    await expect(page).toHaveURL(/\/settings\/trading#gas$/);
    await expect(maxSwap).toHaveValue("77");
  });

  await test.step("the sidebar", async () => {
    await sidebar(page)
      .getByRole("link", { name: t("settings.shell.pages.buying") })
      .click();
    await leaveDialog(page)
      .getByRole("button", { name: t("settings.save.stay") })
      .click();
    await expect(maxSwap).toHaveValue("77");
  });

  await test.step("the top bar; leaving drops the value and nothing was saved", async () => {
    await page
      .getByRole("navigation", { name: t("nav.main") })
      .getByRole("link", { name: t("nav.home") })
      .click();
    await leaveDialog(page)
      .getByRole("button", { name: t("settings.save.leaveConfirm") })
      .click();
    await expect(page).toHaveURL(/\/$/);
    await page
      .getByRole("navigation", { name: t("nav.main") })
      .getByRole("link", { name: t("nav.settings") })
      .click();
    await expect(content(page).getByRole("link", { name: new RegExp(`^${t("settings.shell.line.buys")}`) })).toContainText("$5,000.00");
  });
});

test("settings: reads in Ukrainian at 1024 and at 360 px with no untranslated keys and no sideways scroll", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("diversify-locale", "uk"));
  for (const width of [1024, 360]) {
    await page.setViewportSize({ width, height: 800 });
    for (const path of ["/settings", "/settings/trading", "/settings/integrations"]) {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await expect(page.locator("main [role=status]")).toHaveCount(0);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `${path} at ${width}`).toBeLessThanOrEqual(0);
      expect(await page.locator("main").innerText(), `${path} at ${width}`).not.toMatch(/settings\.[a-z]+\.[a-zA-Z.]+/);
    }
  }
});
