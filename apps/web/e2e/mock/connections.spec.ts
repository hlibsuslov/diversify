import { CHAINS } from "@diversify/shared";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "../support/fixtures.ts";
import { t, tPattern } from "../support/i18n.ts";
import { untranslatedKeys } from "../support/untranslated.ts";

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const JUPITER = t("settings.connections.items.jupiter.label");
const COINGECKO = t("settings.connections.items.coingecko.label");
const ETHEREUM = t("settings.connections.rpcLabel", { chain: CHAINS.ethereum.name });

/** One endpoint or key of the list, found by the button that opens it ("Set up: Jupiter API key"). */
function row(page: Page, label: string): Locator {
  return page.getByRole("listitem").filter({ has: page.getByRole("button", { name: new RegExp(`: ${escapeRegExp(label)}$`) }) });
}

const restartBanner = (page: Page) => page.getByRole("alert").filter({ hasText: t("settings.connections.restartTitle") });

test("connections: what each service is for, where its value comes from, never the value itself", async ({ page }) => {
  await page.goto("/settings/connections");
  await expect(page.getByRole("heading", { level: 1, name: t("settings.connections.nav") })).toBeVisible();
  await expect(page.getByText(t("settings.connections.ownKeys"))).toBeVisible();
  await expect(restartBanner(page)).toBeHidden();

  await test.step("the sections list the chains' endpoints and the keys", async () => {
    const rpc = page.getByRole("region", { name: t("settings.connections.rpcTitle") });
    const keys = page.getByRole("region", { name: t("settings.connections.keysTitle") });
    await expect(rpc.getByRole("listitem")).toHaveCount(3);
    await expect(keys.getByRole("listitem")).toHaveCount(3);
    // A chain without an endpoint of its own runs on the public one, shown by its host.
    await expect(row(page, ETHEREUM)).toContainText(t("settings.connections.source.default"));
    await expect(row(page, ETHEREUM)).toContainText("eth-mainnet.g.alchemy.com");
    await expect(row(page, JUPITER)).toContainText(t("settings.connections.source.none"));
    await expect(row(page, JUPITER)).toContainText(t("settings.connections.items.jupiter.purpose"));
    await expect(row(page, JUPITER)).toContainText(t("settings.connections.nothingSet"));
  });

  await test.step("a key from the environment is read-only: the variable wins, the value shows masked", async () => {
    const coingecko = row(page, COINGECKO);
    await expect(coingecko).toContainText(t("settings.connections.source.env"));
    await expect(coingecko).toContainText("••••7f3a");
    await expect(coingecko).not.toContainText("cg-demo-env-7f3a");
    await coingecko.getByRole("button", { name: `${t("settings.connections.details")}: ${COINGECKO}` }).click();
    await expect(coingecko).toContainText(t("settings.connections.envNote", { env: "DIVERSIFY_COINGECKO_API_KEY" }));
    await expect(coingecko.getByLabel(t("settings.connections.keyField"))).toHaveCount(0);
    await expect(coingecko.getByRole("button", { name: t("settings.connections.save") })).toHaveCount(0);
    await expect(coingecko.getByRole("button", { name: t("settings.connections.clear") })).toHaveCount(0);
    // The saved (here the environment's) value can still be checked.
    await coingecko.getByRole("button", { name: t("settings.connections.test"), exact: true }).click();
    await expect(coingecko.getByRole("list", { name: t("settings.connections.testResults") })).toContainText(tPattern("settings.connections.testOk"));
  });
});

test("connections: enter a key, test it, save it; Diversify has to restart to use it", async ({ page }) => {
  await page.goto("/settings/connections");
  const jupiter = row(page, JUPITER);
  await jupiter.getByRole("button", { name: `${t("settings.connections.setUp")}: ${JUPITER}` }).click();

  const field = jupiter.getByLabel(t("settings.connections.keyField"));
  // Write-only: a key is typed into a password field that starts empty.
  await expect(field).toHaveAttribute("type", "password");
  await expect(field).toHaveValue("");
  await expect(jupiter.getByRole("button", { name: t("settings.connections.save") })).toBeDisabled();
  await expect(jupiter.getByRole("button", { name: t("settings.connections.clear") })).toHaveCount(0);

  await test.step("a refused key is reported by the provider, without echoing it", async () => {
    await field.fill("jup-bad-key-0001");
    await jupiter.getByRole("button", { name: t("settings.connections.test"), exact: true }).click();
    const results = jupiter.getByRole("list", { name: t("settings.connections.testResults") });
    await expect(results).toContainText("HTTP 401");
    await expect(results).not.toContainText("jup-bad-key");
  });

  await test.step("a working key answers with its latency", async () => {
    await field.fill("jup-live-key-1234");
    await jupiter.getByRole("button", { name: t("settings.connections.test"), exact: true }).click();
    await expect(jupiter.getByRole("list", { name: t("settings.connections.testResults") })).toContainText(tPattern("settings.connections.testOk"));
    // Testing saves nothing.
    await expect(restartBanner(page)).toBeHidden();
  });

  await test.step("saving stores it masked and asks for a restart", async () => {
    await jupiter.getByRole("button", { name: t("settings.connections.save") }).click();
    await expect(page.getByText(t("settings.form.saved"), { exact: true })).toBeVisible();
    await expect(jupiter).toContainText(t("settings.connections.source.panel"));
    await expect(jupiter).toContainText("••••1234");
    await expect(jupiter).not.toContainText("jup-live-key-1234");
    await expect(restartBanner(page)).toContainText(t("settings.connections.restartDesc"));
    // The editor closed, and opening it again does not bring the value back.
    await expect(field).toHaveCount(0);
    await jupiter.getByRole("button", { name: `${t("settings.connections.change")}: ${JUPITER}` }).click();
    await expect(jupiter.getByLabel(t("settings.connections.keyField"))).toHaveValue("");
  });

  await test.step("clearing asks first, removes it, and the restart is no longer needed", async () => {
    await jupiter.getByRole("button", { name: t("settings.connections.clear") }).click();
    const dialog = page.getByRole("alertdialog", { name: t("settings.connections.clearTitle", { name: JUPITER }) });
    await dialog.getByRole("button", { name: t("settings.connections.clear") }).click();
    await expect(dialog).toBeHidden();
    await expect(jupiter).toContainText(t("settings.connections.source.none"));
    await expect(restartBanner(page)).toBeHidden();
  });
});

test("connections: RPC endpoints, one URL per line, each tested; a bad line is refused before anything is sent", async ({ page }) => {
  await page.goto("/settings/connections");
  const ethereum = row(page, ETHEREUM);
  await ethereum.getByRole("button", { name: `${t("settings.connections.change")}: ${ETHEREUM}` }).click();
  const field = ethereum.getByLabel(t("settings.connections.rpcField"));
  await expect(field).toHaveValue("");

  await test.step("a line that is not an https URL is refused", async () => {
    await field.fill("https://rpc.example.org/key-1\nnot a url");
    await ethereum.getByRole("button", { name: t("settings.connections.save") }).click();
    await expect(ethereum.getByText(t("settings.connections.invalidUrl"))).toBeVisible();
    await expect(restartBanner(page)).toBeHidden();
  });

  await test.step("each line is tested on its own, showing the host and never the key in the path", async () => {
    await field.fill("https://rpc.example.org/key-1\nhttps://down.example.org/key-2");
    await ethereum.getByRole("button", { name: t("settings.connections.test"), exact: true }).click();
    const results = ethereum.getByRole("list", { name: t("settings.connections.testResults") });
    await expect(results.getByRole("listitem")).toHaveCount(2);
    await expect(results).toContainText(tPattern("settings.connections.testOk"));
    await expect(results).toContainText("fetch failed");
    await expect(results).not.toContainText("key-1");
    await expect(results).not.toContainText("key-2");
  });

  await test.step("a list of up to five is saved; the hosts show, the paths stay hidden", async () => {
    await field.fill("https://rpc.example.org/key-1\nhttps://backup.example.org");
    await ethereum.getByRole("button", { name: t("settings.connections.save") }).click();
    await expect(ethereum).toContainText(t("settings.connections.source.panel"));
    await expect(ethereum).toContainText("https://rpc.example.org/••••");
    await expect(ethereum).toContainText("https://backup.example.org");
    await expect(ethereum).not.toContainText("key-1");
    await expect(restartBanner(page)).toBeVisible();
  });

  await test.step("with nothing typed, Test checks what is saved", async () => {
    await ethereum.getByRole("button", { name: `${t("settings.connections.change")}: ${ETHEREUM}` }).click();
    await ethereum.getByRole("button", { name: t("settings.connections.test"), exact: true }).click();
    await expect(ethereum.getByRole("list", { name: t("settings.connections.testResults") }).getByRole("listitem")).toHaveCount(2);
  });
});

test("connections: fits a 360px phone with an editor open", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto("/settings/connections");
  const ethereum = row(page, ETHEREUM);
  await ethereum.getByRole("button", { name: `${t("settings.connections.change")}: ${ETHEREUM}` }).click();
  await ethereum.getByLabel(t("settings.connections.rpcField")).fill("https://rpc.example.org/a-long-key-0123456789abcdef0123456789abcdef");
  await ethereum.getByRole("button", { name: t("settings.connections.test"), exact: true }).click();
  await expect(ethereum.getByRole("list", { name: t("settings.connections.testResults") })).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, "the page scrolls sideways").toBeLessThanOrEqual(0);
  for (const name of [t("settings.connections.test"), t("settings.connections.save")]) {
    const box = await ethereum.getByRole("button", { name, exact: true }).boundingBox();
    expect(box && box.x + box.width, `${name} sticks out`).toBeLessThanOrEqual(360);
  }
});

test("connections: in Ukrainian, with no untranslated keys", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("diversify-locale", "uk"));
  await page.goto("/settings/connections");
  await expect(page.getByRole("heading", { level: 1, name: t("settings.connections.nav", undefined, "uk") })).toBeVisible();
  const jupiter = t("settings.connections.items.jupiter.label", undefined, "uk");
  await expect(row(page, jupiter)).toContainText(t("settings.connections.source.none", undefined, "uk"));
  await row(page, jupiter)
    .getByRole("button", { name: `${t("settings.connections.setUp", undefined, "uk")}: ${jupiter}` })
    .click();
  await expect(row(page, jupiter).getByLabel(t("settings.connections.keyField", undefined, "uk"))).toBeVisible();
  expect(await untranslatedKeys(page)).toEqual([]);
});
