import { CHAINS } from "@diversify/shared";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "../support/fixtures.ts";
import { t, tPattern, tPlural } from "../support/i18n.ts";
import { untranslatedKeys } from "../support/untranslated.ts";

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const JUPITER = t("settings.connections.items.jupiter.label");
const UNISWAP = t("settings.connections.items.uniswap.label");
const RELAY = t("settings.connections.items.relay.label");
const COINGECKO = t("settings.connections.items.coingecko.label");
const ETHEREUM = t("settings.connections.rpcLabel", { chain: CHAINS.ethereum.name });

/** One endpoint or key of the list, found by the button that opens it ("Set up: Jupiter API key"). */
function row(page: Page, label: string): Locator {
  return page.getByRole("listitem").filter({ has: page.getByRole("button", { name: new RegExp(`: ${escapeRegExp(label)}$`) }) });
}

const dialog = (page: Page, name: string | RegExp) => page.getByRole("dialog", { name });
const restartBanner = (page: Page) => page.getByRole("alert").filter({ hasText: t("settings.connections.restartTitle") });
const results = (scope: Locator) => scope.getByRole("status", { name: t("settings.connections.testResults") });

test("connections: what each service is for, where its value comes from, never the value itself", async ({ page }) => {
  await page.goto("/settings/connections");
  await expect(page.getByRole("heading", { level: 1, name: t("settings.shell.pages.connections") })).toBeVisible();
  await expect(page.getByRole("link", { name: t("help.howToGetIt") })).toHaveCount(2);
  await expect(restartBanner(page)).toBeHidden();

  await test.step("the sections list the chains' endpoints and the keys", async () => {
    const rpc = page.getByRole("region", { name: t("settings.connections.rpcTitle") });
    const keys = page.getByRole("region", { name: t("settings.connections.keysTitle") });
    await expect(rpc.locator("li[id^='provider-']")).toHaveCount(3);
    await expect(keys.locator("li[id^='provider-']")).toHaveCount(6);
    // A chain without an endpoint of its own runs on the public one, shown by its host.
    await expect(row(page, ETHEREUM)).toContainText(t("settings.connections.source.default"));
    await expect(row(page, ETHEREUM)).toContainText("eth-mainnet.g.alchemy.com");
    // A key that is not set says so once, without a second "nothing set" line.
    await expect(row(page, JUPITER)).toContainText(t("settings.connections.source.none"));
    await expect(row(page, JUPITER)).toContainText(t("settings.connections.items.jupiter.purpose"));
    await expect(row(page, JUPITER).getByText(t("settings.connections.source.none"))).toHaveCount(1);
  });

  await test.step("a key says in one line what it serves: its role and the chains", async () => {
    await expect(row(page, JUPITER)).toContainText(t("settings.connections.unlocks.swaps"));
    await expect(row(page, JUPITER)).toContainText(CHAINS.solana.name);
    await expect(row(page, RELAY)).toContainText(t("settings.connections.unlocks.transfers"));
    for (const chain of ["ethereum", "bsc", "solana"] as const) await expect(row(page, RELAY)).toContainText(CHAINS[chain].name);
    // A key not tied to a chain names its role only.
    await expect(row(page, COINGECKO)).toContainText(t("settings.connections.unlocks.ranking"));
  });

  await test.step("a key from the environment is read-only: the variable wins, the value shows masked", async () => {
    const coingecko = row(page, COINGECKO);
    await expect(coingecko).toContainText(t("settings.connections.source.env"));
    await expect(coingecko).toContainText("••••7f3a");
    await expect(coingecko).not.toContainText("cg-demo-env-7f3a");
    await expect(coingecko.getByRole("button", { name: t("settings.connections.removeName", { name: COINGECKO }) })).toHaveCount(0);
    await coingecko.getByRole("button", { name: `${t("settings.connections.details")}: ${COINGECKO}` }).click();
    const details = dialog(page, COINGECKO);
    await expect(details).toContainText(t("settings.connections.envNote", { env: "DIVERSIFY_COINGECKO_API_KEY" }));
    await expect(details.getByLabel(t("settings.connections.keyDialog.field"))).toHaveCount(0);
    await expect(details.getByRole("button", { name: t("settings.connections.keyDialog.save") })).toHaveCount(0);
    // The value in use can still be checked.
    await details.getByRole("button", { name: t("settings.connections.test"), exact: true }).click();
    await expect(results(details)).toContainText(tPattern("settings.connections.latency"));
  });
});

test("connections: a key is typed into a dialog, tested, saved masked, replaced and removed", async ({ page }) => {
  await page.goto("/settings/connections");
  const jupiter = row(page, JUPITER);
  await jupiter.getByRole("button", { name: `${t("settings.connections.setUp")}: ${JUPITER}` }).click();
  const editor = dialog(page, JUPITER);
  const field = editor.getByLabel(t("settings.connections.keyDialog.field"));

  await test.step("write-only: an empty password field, Save waits for a key", async () => {
    await expect(field).toHaveAttribute("type", "password");
    await expect(field).toHaveValue("");
    await expect(editor.getByRole("button", { name: t("settings.connections.keyDialog.save") })).toBeDisabled();
  });

  await test.step("the eye shows what was typed, and hides it again", async () => {
    await field.fill("jup-bad-key-0001");
    await editor.getByRole("button", { name: t("settings.connections.keyDialog.show") }).click();
    await expect(field).toHaveAttribute("type", "text");
    await editor.getByRole("button", { name: t("settings.connections.keyDialog.hide") }).click();
    await expect(field).toHaveAttribute("type", "password");
  });

  await test.step("a refused key is named as refused, without echoing it; typing again drops the old result", async () => {
    await editor.getByRole("button", { name: t("settings.connections.test"), exact: true }).click();
    await expect(results(editor)).toContainText(t("settings.connections.outcome.auth"));
    await expect(editor.getByText("jup-bad-key-0001", { exact: false })).toHaveCount(0);
    await field.fill("jup-live-key-1234");
    await expect(results(editor)).toBeEmpty();
    await editor.getByRole("button", { name: t("settings.connections.test"), exact: true }).click();
    await expect(results(editor)).toContainText(tPattern("settings.connections.latency"));
    // Testing saves nothing.
    await expect(restartBanner(page)).toBeHidden();
  });

  await test.step("cancelling forgets the key: the dialog opens empty again", async () => {
    await editor.getByRole("button", { name: t("common.cancel") }).click();
    await expect(editor).toBeHidden();
    await expect(jupiter).toContainText(t("settings.connections.source.none"));
    await jupiter.getByRole("button", { name: `${t("settings.connections.setUp")}: ${JUPITER}` }).click();
    await expect(field).toHaveValue("");
    await field.fill("jup-live-key-1234");
  });

  await test.step("saving stores it masked and closes", async () => {
    await editor.getByRole("button", { name: t("settings.connections.keyDialog.save") }).click();
    await expect(editor).toBeHidden();
    await expect(page.getByText(t("settings.form.saved"), { exact: true })).toBeVisible();
    await expect(jupiter).toContainText(t("settings.connections.source.panel"));
    await expect(jupiter).toContainText("••••1234");
    expect(await page.content()).not.toContain("jup-live-key-1234");
  });

  await test.step("replacing opens an empty field, and the masked value is not taken for a key", async () => {
    await jupiter.getByRole("button", { name: `${t("settings.connections.replace")}: ${JUPITER}` }).click();
    const replace = dialog(page, t("settings.connections.keyDialog.replaceTitle", { name: JUPITER }));
    await expect(replace).toContainText(t("settings.connections.keyDialog.nowPanel", { value: "••••1234" }));
    await expect(replace.getByLabel(t("settings.connections.keyDialog.field"))).toHaveValue("");
    await replace.getByLabel(t("settings.connections.keyDialog.field")).fill("••••1234");
    await replace.getByRole("button", { name: t("settings.connections.keyDialog.save") }).click();
    await expect(replace.getByText(t("settings.connections.masked"))).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(replace).toBeHidden();
    await expect(jupiter).toContainText("••••1234");
  });

  await test.step("removing asks first, says what changes, and the key is gone", async () => {
    await jupiter.getByRole("button", { name: t("settings.connections.removeName", { name: JUPITER }) }).click();
    const confirm = page.getByRole("alertdialog", { name: t("settings.connections.removeTitle", { name: JUPITER }) });
    await expect(confirm).toContainText(t("settings.connections.items.jupiter.removed"));
    await confirm.getByRole("button", { name: t("settings.connections.remove") }).click();
    await expect(confirm).toBeHidden();
    await expect(jupiter).toContainText(t("settings.connections.source.none"));
  });
});

test("connections: the key guide, paste fallback and compact test fit a phone", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto("/settings/connections");
  await row(page, JUPITER).getByRole("button").click();
  const editor = dialog(page, JUPITER);
  const field = editor.getByLabel(t("settings.connections.keyDialog.field"));
  const guide = editor.getByRole("button", { name: t("help.howToGetIt") });
  const check = editor.getByRole("button", { name: t("settings.connections.test"), exact: true });
  await expect(check).toBeDisabled();
  await expect(guide).toHaveAttribute("aria-expanded", "false");
  await guide.click();
  await expect(editor.getByText(t("settings.connections.keyDialog.guide"))).toBeVisible();
  await expect(editor.getByRole("link", { name: t("settings.connections.keyDialog.getKey") })).toHaveAttribute("href", "https://portal.jup.ag");
  await guide.click();

  // Keep both the system clipboard and its permissions untouched.
  await page.evaluate(() => {
    let denied = true;
    navigator.clipboard.readText = async () => {
      if (denied) {
        denied = false;
        throw new DOMException("Denied", "NotAllowedError");
      }
      return "  sample-key-1234  ";
    };
  });
  const paste = editor.getByRole("button", { name: t("common.code.paste") });
  await paste.click();
  await expect(field).toBeFocused();
  await expect(editor.getByRole("alert")).toHaveText(t("settings.connections.keyDialog.pasteFailed"));
  await paste.click();
  await expect(field).toHaveValue("sample-key-1234");
  await expect(field).toHaveAttribute("type", "password");
  await expect(editor.getByRole("alert")).toHaveCount(0);
  await check.click();
  await expect(results(editor)).toContainText(tPattern("settings.connections.latency"));
  expect(await editor.evaluate((node) => Array.from(node.querySelectorAll("div")).every((el) => el.scrollWidth <= el.clientWidth + 1))).toBe(true);
  await editor.getByRole("button", { name: t("common.code.clear") }).click();
  await expect(field).toBeFocused();
  await expect(results(editor)).toBeEmpty();
});

test("connections: a late success cannot validate a different key", async ({ page }) => {
  await page.goto("/settings/connections");
  await row(page, JUPITER).getByRole("button").click();
  const editor = dialog(page, JUPITER);
  const field = editor.getByLabel(t("settings.connections.keyDialog.field"));
  const check = editor.getByRole("button", { name: t("settings.connections.test"), exact: true });
  await field.fill("sample-key-1234");
  await page.evaluate(() => {
    const inner = window.fetch.bind(window);
    let first = true;
    window.fetch = async (input, init) => {
      const response = inner(input, init);
      if (first && String(input instanceof Request ? input.url : input).includes("/providers/test")) {
        first = false;
        await new Promise<void>((resolve) => window.addEventListener("release-probe", () => resolve(), { once: true }));
        await response;
        window.dispatchEvent(new Event("probe-released"));
      }
      return response;
    };
  });
  await check.click();
  await expect(check).toHaveAttribute("aria-busy", "true");
  await field.fill("sample-bad-key");
  await expect(check).toBeEnabled();
  await check.click();
  await expect(results(editor)).toContainText(t("settings.connections.outcome.auth"));
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        window.addEventListener("probe-released", () => requestAnimationFrame(() => requestAnimationFrame(() => resolve())), { once: true });
        window.dispatchEvent(new Event("release-probe"));
      }),
  );
  await expect(results(editor)).toContainText(t("settings.connections.outcome.auth"));
});

test("connections: a key the engine reads at start asks for a restart; the Uniswap key does not turn its venue on", async ({ page }) => {
  await page.goto("/settings/connections");
  await row(page, UNISWAP)
    .getByRole("button", { name: `${t("settings.connections.setUp")}: ${UNISWAP}` })
    .click();
  const uniswap = dialog(page, UNISWAP);
  await uniswap.getByLabel(t("settings.connections.keyDialog.field")).fill("uni-live-key-5678");
  await uniswap.getByRole("button", { name: t("settings.connections.keyDialog.save") }).click();
  await expect(row(page, UNISWAP)).toContainText("••••5678");
  await expect(restartBanner(page)).toBeHidden();

  // The Relay key is handed to the running client, like the Jupiter and Uniswap keys.
  await row(page, RELAY)
    .getByRole("button", { name: `${t("settings.connections.setUp")}: ${RELAY}` })
    .click();
  const relay = dialog(page, RELAY);
  await relay.getByLabel(t("settings.connections.keyDialog.field")).fill("relay-live-key-9012");
  await relay.getByRole("button", { name: t("settings.connections.keyDialog.save") }).click();
  await expect(row(page, RELAY)).toContainText("••••9012");
  await expect(restartBanner(page)).toBeHidden();

  const PYTH = t("settings.connections.items.pyth.label");
  await row(page, PYTH)
    .getByRole("button", { name: `${t("settings.connections.setUp")}: ${PYTH}` })
    .click();
  const pyth = dialog(page, PYTH);
  await expect(pyth).toContainText(t("settings.connections.keyDialog.appliesRestart"));
  await pyth.getByLabel(t("settings.connections.keyDialog.field")).fill("pyth-key-0042");
  await pyth.getByRole("button", { name: t("settings.connections.keyDialog.save") }).click();
  await expect(restartBanner(page)).toBeVisible();

  await page.goto("/settings#venues");
  await expect(page.getByRole("switch", { name: t("settings.venues.uniswap") })).not.toBeChecked();
});

test("connections: RPC endpoints are added, tested, reordered and saved in a dialog that never shows a key", async ({ page }) => {
  await page.goto("/settings/connections");
  const ethereum = row(page, ETHEREUM);
  await ethereum.getByRole("button", { name: `${t("settings.connections.change")}: ${ETHEREUM}` }).click();
  const editor = dialog(page, ETHEREUM);
  const field = editor.getByLabel(t("settings.connections.rpcDialog.addLabel"));
  const list = editor.getByRole("list").first();

  await test.step("with none of its own, the chain runs on the public endpoints, which can be checked", async () => {
    await expect(editor).toContainText(t("settings.connections.rpcDialog.fallbackDefault", { chain: CHAINS.ethereum.name }));
    await editor.getByRole("button", { name: t("settings.connections.rpcDialog.testCurrent") }).click();
    await expect(editor).toContainText(tPattern("settings.connections.latency"));
  });

  await test.step("a line that is not an https URL, or a repeat, is refused before anything is added", async () => {
    await field.fill("https://rpc.example.org/key-1\nnot a url");
    await editor.getByRole("button", { name: t("settings.connections.rpcDialog.add"), exact: true }).click();
    await expect(editor.getByText(t("settings.connections.invalidUrl"))).toBeVisible();
    await field.fill("https://rpc.example.org/key-1\nhttps://rpc.example.org/key-2\nhttps://wrong.example.org/key-3");
    await editor.getByRole("button", { name: t("settings.connections.rpcDialog.add"), exact: true }).click();
    await expect(field).toHaveValue("");
    await field.fill("https://rpc.example.org/key-1");
    await editor.getByRole("button", { name: t("settings.connections.rpcDialog.add"), exact: true }).click();
    await expect(editor.getByText(t("settings.connections.duplicate"))).toBeVisible();
    await field.fill("");
  });

  await test.step("the list shows hosts only: two keys on one host are two entries, told apart by their place", async () => {
    await expect(list.getByRole("listitem")).toHaveCount(3);
    await expect(list.getByText("https://rpc.example.org/••••")).toHaveCount(2);
    await expect(editor).not.toContainText("key-1");
    await expect(editor).not.toContainText("key-2");
    await expect(list.getByRole("listitem").first()).toContainText(t("settings.connections.rpcDialog.primary"));
  });

  await test.step("each entry is tested on its own; a wrong network says so; testing keeps the order", async () => {
    await editor.getByRole("button", { name: t("settings.connections.rpcDialog.testAll") }).click();
    await expect(list.getByRole("listitem").nth(0)).toContainText(tPattern("settings.connections.latency"));
    await expect(list.getByRole("listitem").nth(2)).toContainText(t("settings.connections.outcome.wrongNetwork", { chain: CHAINS.ethereum.name }));
    await expect(list.getByRole("listitem").nth(2)).toContainText("wrong.example.org");
  });

  await test.step("the failing one moves to the end and the other backup up; the results stay with their entry", async () => {
    await editor.getByRole("button", { name: t("settings.connections.rpcDialog.moveUp", { name: "3. https://wrong.example.org/••••" }) }).click();
    await expect(list.getByRole("listitem").nth(1)).toContainText("wrong.example.org");
    await expect(list.getByRole("listitem").nth(1)).toContainText(t("settings.connections.outcome.wrongNetwork", { chain: CHAINS.ethereum.name }));
    await editor.getByRole("button", { name: t("settings.connections.rpcDialog.removeEndpoint", { name: "2. https://wrong.example.org/••••" }) }).click();
    await expect(list.getByRole("listitem")).toHaveCount(2);
  });

  await test.step("saving applies the list; the row shows the primary host and a backup count", async () => {
    await editor.getByRole("button", { name: t("settings.connections.save") }).click();
    await expect(editor).toBeHidden();
    await expect(ethereum).toContainText(t("settings.connections.source.panel"));
    await expect(ethereum).toContainText("https://rpc.example.org/••••");
    await expect(ethereum).toContainText(tPlural("settings.connections.backups", 1));
    expect(await page.content()).not.toContain("key-1");
  });

  await test.step("opened again, the saved order is back and nothing is tested yet", async () => {
    await ethereum.getByRole("button", { name: `${t("settings.connections.change")}: ${ETHEREUM}` }).click();
    await expect(list.getByRole("listitem")).toHaveCount(2);
    await expect(list.getByRole("listitem").first()).toContainText(t("settings.connections.notTested"));
  });

  await test.step("cancel throws away a change: a removed entry comes back next time", async () => {
    await editor.getByRole("button", { name: t("settings.connections.rpcDialog.removeEndpoint", { name: "1. https://rpc.example.org/••••" }) }).click();
    await expect(list.getByRole("listitem")).toHaveCount(1);
    await editor.getByRole("button", { name: t("common.cancel") }).click();
    await ethereum.getByRole("button", { name: `${t("settings.connections.change")}: ${ETHEREUM}` }).click();
    await expect(list.getByRole("listitem")).toHaveCount(2);
  });

  await test.step("removing every entry says where the chain goes back to, and saving does that", async () => {
    for (const n of [2, 1])
      await editor.getByRole("button", { name: t("settings.connections.rpcDialog.removeEndpoint", { name: `${n}. https://rpc.example.org/••••` }) }).click();
    await expect(editor).toContainText(t("settings.connections.rpcDialog.fallbackPanel", { chain: CHAINS.ethereum.name, env: "DIVERSIFY_RPC_ETHEREUM" }));
    await editor.getByRole("button", { name: t("settings.connections.save") }).click();
    await expect(editor).toBeHidden();
    await expect(ethereum).toContainText(t("settings.connections.source.default"));
  });
});

test("connections: RPC paste, guide and testing a draft without saving", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto("/settings/connections");
  const open = row(page, ETHEREUM).getByRole("button", { name: `${t("settings.connections.change")}: ${ETHEREUM}` });
  await open.click();
  const editor = dialog(page, ETHEREUM);
  const guide = editor.getByRole("button", { name: t("help.howToGetIt") });
  const field = editor.getByLabel(t("settings.connections.rpcDialog.addLabel"));
  const paste = editor.getByRole("button", { name: t("common.code.paste") });
  const testAll = editor.getByRole("button", { name: t("settings.connections.rpcDialog.testAll") });

  await guide.click();
  await expect(editor.getByText(t("settings.connections.rpcDialog.guide"))).toBeVisible();
  await expect(editor.getByRole("link", { name: t("help.learnMore") })).toHaveAttribute("href", "/help/rpc");
  await guide.click();

  await page.evaluate(() => {
    navigator.clipboard.readText = async () => "";
  });
  await paste.click();
  await expect(field).toBeFocused();
  await expect(editor.getByRole("alert")).toHaveText(t("settings.connections.rpcDialog.pasteFailed"));
  await field.fill("not a URL");
  await testAll.click();
  await expect(editor.getByRole("alert")).toHaveText(t("settings.connections.invalidUrl"));
  await field.clear();

  await page.evaluate(() => {
    navigator.clipboard.readText = async () => "https://rpc.example.org/test-secret\nhttps://wrong.example.org/test-secret";
  });
  await paste.click();
  await expect(field).toBeFocused();
  await testAll.click();
  await expect(field).toHaveValue("");
  await expect(editor).not.toContainText("test-secret");
  const entries = editor.getByRole("listitem");
  await expect(entries).toHaveCount(2);
  await expect(entries.first()).toContainText(tPattern("settings.connections.latency"));
  await expect(entries.last()).toContainText(t("settings.connections.outcome.wrongNetwork", { chain: CHAINS.ethereum.name }));
  expect(await editor.evaluate((node) => Array.from(node.querySelectorAll("div")).every((el) => el.scrollWidth <= el.clientWidth + 1))).toBe(true);
  await editor.getByRole("button", { name: t("common.cancel") }).click();
  await open.click();
  await expect(editor).toContainText(t("settings.connections.rpcDialog.fallbackDefault"));
  await expect(editor).not.toContainText("rpc.example.org");
});

test("connections: Test runs once per press", async ({ page }) => {
  await page.goto("/settings/connections");
  // The mock API answers inside the page, so count the calls there. It wraps fetch after an async import and never calls
  // the fetch it wrapped, so the counter goes on top of it: once the app has rendered, which happens after the mock is in.
  await expect(row(page, ETHEREUM)).toBeVisible();
  await page.evaluate(() => {
    const w = window as unknown as { fetch: typeof fetch; probes: number };
    const inner = w.fetch.bind(window);
    w.probes = 0;
    w.fetch = (input, init) => {
      if (String(input instanceof Request ? input.url : input).includes("/settings/sources/rpc-test")) w.probes++;
      return inner(input, init);
    };
  });
  await row(page, ETHEREUM)
    .getByRole("button", { name: `${t("settings.connections.change")}: ${ETHEREUM}` })
    .click();
  const editor = dialog(page, ETHEREUM);
  await editor.getByLabel(t("settings.connections.rpcDialog.addLabel")).fill("https://rpc.example.org/key-1");
  await editor.getByRole("button", { name: t("settings.connections.rpcDialog.add"), exact: true }).click();
  await editor.getByRole("button", { name: t("settings.connections.rpcDialog.testAll") }).dblclick();
  await expect(editor).toContainText(tPattern("settings.connections.latency"));
  expect(await page.evaluate(() => (window as unknown as { probes: number }).probes)).toBe(1);
});

test("connections: fits a 360px phone with a dialog open", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 760 });
  await page.goto("/settings/connections");
  await row(page, ETHEREUM)
    .getByRole("button", { name: `${t("settings.connections.change")}: ${ETHEREUM}` })
    .click();
  const editor = dialog(page, ETHEREUM);
  await editor.getByLabel(t("settings.connections.rpcDialog.addLabel")).fill("https://rpc.example.org/a-long-key-0123456789abcdef0123456789abcdef");
  await editor.getByRole("button", { name: t("settings.connections.rpcDialog.add"), exact: true }).click();
  await editor.getByRole("button", { name: t("settings.connections.rpcDialog.testAll") }).click();
  await expect(editor).toContainText(tPattern("settings.connections.latency"));
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, "the page scrolls sideways").toBeLessThanOrEqual(0);
  for (const name of [t("settings.connections.rpcDialog.testAll"), t("settings.connections.save"), t("common.cancel")]) {
    const box = await editor.getByRole("button", { name, exact: true }).boundingBox();
    expect(box && box.x + box.width, `${name} sticks out`).toBeLessThanOrEqual(360);
  }
});

test("connections: in Ukrainian, with no untranslated keys", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("diversify-locale", "uk"));
  await page.goto("/settings/connections");
  await expect(page.getByRole("heading", { level: 1, name: t("settings.shell.pages.connections", undefined, "uk") })).toBeVisible();
  const jupiter = t("settings.connections.items.jupiter.label", undefined, "uk");
  await expect(row(page, jupiter)).toContainText(t("settings.connections.source.none", undefined, "uk"));
  await row(page, jupiter)
    .getByRole("button", { name: `${t("settings.connections.setUp", undefined, "uk")}: ${jupiter}` })
    .click();
  await expect(page.getByRole("dialog").getByLabel(t("settings.connections.keyDialog.field", undefined, "uk"))).toBeVisible();
  expect(await untranslatedKeys(page)).toEqual([]);
});

test("connections: the Solana endpoint and the Jupiter key say what they change for the speed of buys", async ({ page }) => {
  await page.goto("/settings/connections");
  const solana = row(page, t("settings.connections.rpcLabel", { chain: CHAINS.solana.name }));
  await expect(solana).toContainText(t("settings.connections.items.rpc.speedSolana"));
  // The other chains' endpoints carry no such line.
  await expect(row(page, ETHEREUM)).not.toContainText(t("settings.connections.items.rpc.speedSolana"));
  await expect(row(page, JUPITER)).toContainText(t("settings.connections.items.jupiter.speedKeyless", { keyless: "2.1" }));
});

test("connections: a typed key and an added endpoint can be looked at", async ({ page }) => {
  await page.goto("/settings/connections");

  await page.getByRole("button", { name: t("settings.connections.rowAction", { action: t("settings.connections.setUp"), name: JUPITER }) }).click();
  const key = dialog(page, JUPITER);
  const field = key.getByLabel(t("settings.connections.keyDialog.field"), { exact: true });
  await field.fill("jup-test-key");
  await expect(field).toHaveAttribute("type", "password");
  await key.getByRole("button", { name: t("settings.connections.keyDialog.show") }).click();
  await expect(field).toHaveAttribute("type", "text");
  // An emptied field hides again.
  await key.getByRole("button", { name: t("common.code.clear") }).click();
  await field.fill("another-key");
  await expect(field).toHaveAttribute("type", "password");
  await key.getByRole("button", { name: t("common.cancel") }).click();

  await page.getByRole("button", { name: t("settings.connections.rowAction", { action: t("settings.connections.change"), name: ETHEREUM }) }).click();
  const rpc = dialog(page, ETHEREUM);
  await rpc.getByLabel(t("settings.connections.rpcDialog.addLabel")).fill("https://rpc.example.org/v2/secret-path");
  await rpc.getByRole("button", { name: t("settings.connections.rpcDialog.add"), exact: true }).click();
  await expect(rpc).not.toContainText("secret-path");
  await rpc.getByRole("button", { name: t("settings.connections.rpcDialog.showEndpoint", { name: "1. https://rpc.example.org/••••" }) }).click();
  await expect(rpc).toContainText("secret-path");
});
