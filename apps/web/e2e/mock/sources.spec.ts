import { CHAINS } from "@diversify/shared";
import type { Page } from "@playwright/test";
import { expect, test } from "../support/fixtures.ts";
import { t } from "../support/i18n.ts";
import { untranslatedKeys } from "../support/untranslated.ts";

const EVM_SAMPLE = "0x000000000000000000000000000000000000dEaD";
const ETHEREUM = CHAINS.ethereum.name;

const section = (page: Page, key: Parameters<typeof t>[0]) => page.getByRole("region", { name: t(key) });
const saveBar = (page: Page) => page.getByRole("region", { name: t("settings.form.unsaved") });

test("data sources: explorers show the link they make, a custom one is checked and previewed before saving", async ({ page }) => {
  await page.goto("/settings/sources");
  await expect(page.getByRole("heading", { level: 1, name: t("settings.sources.nav") })).toBeVisible();
  const explorers = section(page, "settings.sources.explorersTitle");

  await test.step("each chain names its explorer and the site its links open, not a link of forty zeros", async () => {
    await expect(explorers.getByRole("combobox", { name: t("settings.sources.explorerFor", { chain: ETHEREUM }) })).toContainText("Etherscan");
    await expect(explorers).toContainText(new URL(CHAINS.ethereum.explorerAddress.replace("{}", EVM_SAMPLE)).host);
    await expect(explorers).not.toContainText(EVM_SAMPLE);
    await expect(explorers.getByRole("link", { name: t("help.learnMore") })).toBeVisible();
  });

  await test.step("a custom template without {} has no example and is refused on save", async () => {
    await explorers.getByRole("combobox", { name: t("settings.sources.explorerFor", { chain: ETHEREUM }) }).click();
    await page.getByRole("option", { name: t("settings.sources.presetCustom") }).click();
    const tx = explorers.getByLabel(t("settings.sources.tpl.tx")).first();
    await tx.fill("https://scan.example.org/tx/");
    await expect(explorers.getByText(t("settings.sources.exampleInvalid"))).toBeVisible();
    await saveBar(page)
      .getByRole("button", { name: t("settings.form.save") })
      .click();
    await expect(explorers.getByText(t("settings.sources.invalidTemplate"))).toBeVisible();
    await expect(tx).toBeFocused();
  });

  await test.step("plain http to a remote host is refused; a local one is fine and previews with the example", async () => {
    const tx = explorers.getByLabel(t("settings.sources.tpl.tx")).first();
    await tx.fill("http://scan.example.org/tx/{}");
    await expect(explorers.getByText(t("settings.sources.exampleInvalid"))).toBeVisible();
    await tx.fill("http://localhost:4000/tx/{}");
    await expect(explorers).toContainText(`http://localhost:4000/tx/0x${"0".repeat(64)}`);
  });

  await test.step("discarding puts the saved explorer back", async () => {
    await saveBar(page)
      .getByRole("button", { name: t("settings.form.discard") })
      .click();
    await expect(explorers.getByRole("combobox", { name: t("settings.sources.explorerFor", { chain: ETHEREUM }) })).toContainText("Etherscan");
    await expect(saveBar(page)).toBeHidden();
  });
});

test("data sources: checks are grouped by what they do, Ask AI says where it goes, a custom checker previews its link", async ({ page }) => {
  await page.goto("/settings/sources");
  const checks = section(page, "settings.sources.checksTitle");

  await test.step("groups, and a reminder that a link is not a verdict", async () => {
    for (const key of [
      "settings.sources.checksOnExplorer",
      "settings.sources.checksIndependent",
      "settings.sources.checksAi",
      "settings.sources.checksOwn",
    ] as const)
      await expect(checks.getByRole("heading", { name: t(key) })).toBeVisible();
    await expect(checks).toContainText(t("settings.sources.checksNote"));
  });

  await test.step("Ask AI names the public fields it sends and the site it opens", async () => {
    await expect(checks).toContainText(t("settings.sources.aiHelp"));
    await expect(checks).toContainText(t("settings.sources.aiOpens", { host: "chatgpt.com" }));
    await checks.getByRole("combobox", { name: t("settings.sources.assistant") }).click();
    await page.getByRole("option", { name: "Perplexity" }).click();
    await expect(checks).toContainText(t("settings.sources.aiOpens", { host: "www.perplexity.ai" }));
    // Switched off, the assistant choice goes away with it.
    await checks.getByRole("switch", { name: t("settings.sources.aiTitle") }).click();
    await expect(checks.getByRole("combobox", { name: t("settings.sources.assistant") })).toHaveCount(0);
  });

  await test.step("a custom checker needs a name and {address}; its example fills chain, chain id and address", async () => {
    await checks.getByRole("button", { name: t("settings.sources.addChecker") }).click();
    const url = checks.getByRole("textbox", { name: t("settings.sources.checkerUrl") });
    await url.fill("https://check.example.org/{chainId}/{token}");
    await expect(checks.getByText(t("settings.sources.exampleInvalid"))).toBeVisible();
    await url.fill("https://check.example.org/{chain}/{chainId}/{address}");
    await expect(checks).toContainText(`https://check.example.org/ethereum/1/${EVM_SAMPLE}`);
    await saveBar(page)
      .getByRole("button", { name: t("settings.form.save") })
      .click();
    await expect(checks.getByText(t("settings.sources.nameRequired"))).toBeVisible();
    await checks.getByRole("textbox", { name: t("settings.sources.checkerName") }).fill("My checker");
    await saveBar(page)
      .getByRole("button", { name: t("settings.form.save") })
      .click();
    await expect(page.getByText(t("settings.form.saved"), { exact: true })).toBeVisible();
    await expect(saveBar(page)).toBeHidden();
  });

  await test.step("leaving and coming back, the checker and the switched-off assistant are still there", async () => {
    // The mock API lives in the page, so move within the app instead of reloading it.
    const nav = page.getByRole("navigation", { name: t("settings.nav.label") });
    await nav.getByRole("link", { name: t("settings.shell.pages.connections") }).click();
    await nav.getByRole("link", { name: t("settings.sources.nav") }).click();
    await expect(section(page, "settings.sources.checksTitle").getByRole("textbox", { name: t("settings.sources.checkerName") })).toHaveValue("My checker");
    await expect(section(page, "settings.sources.checksTitle").getByRole("switch", { name: t("settings.sources.aiTitle") })).not.toBeChecked();
  });
});

test("data sources: the RPC nodes' old address leads to Connections, where they are changed and stay masked", async ({ page }) => {
  await page.goto("/settings/sources#rpc");
  await expect(page).toHaveURL(/\/settings\/connections#rpc$/);
  const rpc = page.locator("#rpc");
  await expect(rpc).toBeInViewport();
  await expect(rpc).toContainText(t("settings.connections.source.default"));
  await expect(rpc).toContainText("eth-mainnet.g.alchemy.com");

  const label = t("settings.connections.rpcLabel", { chain: ETHEREUM });
  await page.getByRole("button", { name: `${t("settings.connections.change")}: ${label}` }).click();
  const editor = page.getByRole("dialog", { name: label });
  await editor.getByLabel(t("settings.connections.rpcDialog.addLabel")).fill("https://own-node.example.org/secret-key");
  await editor.getByRole("button", { name: t("settings.connections.save") }).click();
  await expect(editor).toBeHidden();

  // One list per chain, and only here: what was saved is shown masked.
  await expect(rpc).toContainText(t("settings.connections.source.panel"));
  await expect(rpc).toContainText("https://own-node.example.org/••••");
  expect(await page.content()).not.toContain("secret-key");
  // Data sources no longer repeats the list.
  await page
    .getByRole("navigation", { name: t("settings.nav.label") })
    .getByRole("link", { name: t("settings.sources.nav") })
    .click();
  await expect(page.getByRole("region", { name: t("settings.form.marketTitle") })).toBeVisible();
  await expect(page.getByRole("main")).not.toContainText("own-node.example.org");
});

test("data sources: market data is its own group: a switch waits for Save, says what it was, and Discard puts it back", async ({ page }) => {
  await page.goto("/settings/advanced#market-data");
  await expect(page).toHaveURL(/\/settings\/sources#market-data$/);
  const market = page.getByRole("region", { name: t("settings.form.marketTitle") });
  await expect(market).toBeInViewport();
  const lists = market.getByRole("switch", { name: t("settings.form.tokenLists") });
  await expect(lists).toBeChecked();
  await expect(saveBar(page)).toHaveCount(0);

  await lists.click();
  await expect(market).toContainText(t("settings.advancedForm.tokenListsOff"));
  await expect(market).toContainText(t("settings.shell.save.was", { value: t("settings.shell.save.on") }));
  await saveBar(page)
    .getByRole("button", { name: t("settings.form.discard") })
    .click();
  await expect(lists).toBeChecked();
  await expect(saveBar(page)).toHaveCount(0);

  await lists.click();
  await saveBar(page)
    .getByRole("button", { name: t("settings.form.save") })
    .click();
  await expect(page.getByText(t("settings.form.saved"), { exact: true })).toBeVisible();
  await expect(saveBar(page)).toHaveCount(0);
  await expect(lists).not.toBeChecked();
  // Said only after a save in this visit.
  await expect(market.getByRole("status")).toContainText(/\d{1,2}:\d{2}/);
});

test("data sources: fits a 360px phone, and reads in Ukrainian with no untranslated keys", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 760 });
  await page.addInitScript(() => localStorage.setItem("diversify-locale", "uk"));
  await page.goto("/settings/sources");
  await expect(page.getByRole("heading", { level: 1, name: t("settings.sources.nav", undefined, "uk") })).toBeVisible();
  await expect(page.getByRole("region", { name: t("settings.form.marketTitle", undefined, "uk") })).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, "the page scrolls sideways").toBeLessThanOrEqual(0);
  expect(await untranslatedKeys(page)).toEqual([]);
});
