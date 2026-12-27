// Takes the README's pictures from the mock panel, light and dark, and frames them:
//
//   node apps/web/scripts/capture-screens.mjs            # every picture
//   node apps/web/scripts/capture-screens.mjs home …     # only these
//
// It starts the mock panel itself on a free port, with the showcase account (src/dev/mock-showcase.ts) and the page's clock on a trading
// day, answers the panel's icon requests with real marks (scripts/marks.mjs), writes docs/media/screens/<name>.png and <name>-dark.png
// (1440x900 viewport, device scale 2; not in git) and runs scripts/frame-screenshots.py (Python with Pillow) over them.
//
// A picture is taken only when every icon on it is the real one. Otherwise the script says what is missing and ends with an error: an
// image that did not load, initials in place of a logo, a chain that should be on the picture and is not.
import { spawnSync } from "node:child_process";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { chromium } from "@playwright/test";
import { createServer } from "vite";
import { markFor } from "./marks.mjs";

const WEB = path.resolve(import.meta.dirname, "..");
const ROOT = path.resolve(WEB, "../..");
const OUT = path.join(ROOT, "docs/media/screens");
/** A Thursday while the US market is open. */
const PAGE_TIME = new Date("2026-12-17T15:30:00Z");
const ALL_CHAINS = ["ethereum", "bsc", "solana"];

const button = (scope, name) => scope.getByRole("button", { name, exact: true });
const openStrategy = (page) => button(page, "Everyday mix").click();
const openBasket = (page) => page.getByRole("button", { name: /Edit.*Everyday mix/ }).click();
const toTop = (locator) => locator.evaluate((el) => el.scrollIntoView({ block: "start" }));
const GUIDE = "/settings/integrations";
const showGuide = (page) => toTop(page.locator("#connect"));
/** The guide at one of its steps: long before it, so its choices stay above the picture. */
const showStep = (page, name) =>
  page
    .locator("#connect ol")
    .getByText(name, { exact: true })
    .evaluate((el) => el.scrollIntoView({ block: "center" }));
const requested = (page) =>
  page
    .locator("#connect ol")
    .getByText(/asks for access: compare the code/)
    .waitFor();

/**
 * Each picture: the page, what to open on it first, and the chains whose marks must be on it (all three unless said otherwise).
 * Names match the README, docs/CONNECT_AI.md and docs/media/framed.
 */
const SHOTS = [
  { name: "home", path: "/" },
  { name: "portfolio", path: "/portfolio", chains: [] },
  { name: "strategies", path: "/strategies" },
  { name: "strategy", path: "/strategies", open: openStrategy },
  {
    name: "deposit",
    path: "/strategies",
    open: async (page) => {
      await openStrategy(page);
      await page.getByRole("tab", { name: "Deposit" }).click();
    },
  },
  {
    name: "strategy-wizard",
    path: "/strategies",
    chains: [],
    open: async (page) => {
      await button(page, "New strategy").first().click();
      const dialog = page.getByRole("dialog");
      for (const step of ["Deposits", "What to buy", "When to buy"]) await button(dialog, `Next: ${step}`).click();
      await dialog.getByRole("radio", { name: "Daily" }).click();
    },
  },
  { name: "baskets", path: "/strategies/baskets" },
  {
    name: "basket-editor",
    path: "/strategies/baskets",
    open: async (page) => {
      await openBasket(page);
      await page
        .getByRole("dialog")
        .getByRole("button", { name: /etails.*SPYx/ })
        .click();
    },
  },
  {
    name: "asset-picker",
    path: "/strategies/baskets",
    open: async (page) => {
      await openBasket(page);
      await page
        .getByRole("dialog")
        .getByRole("button", { name: /^Add token/ })
        .click();
      await page.getByRole("dialog", { name: "Add tokens" }).getByRole("radio", { name: "All chains" }).click();
    },
  },
  { name: "tokens", path: "/strategies/tokens" },
  {
    name: "token",
    path: "/strategies/tokens",
    chains: ["solana"],
    open: async (page) => {
      await page.locator("main tbody").getByText("cbBTC", { exact: true }).click();
      await toTop(page.getByRole("dialog").getByRole("heading", { name: "Availability" }));
    },
  },
  { name: "activity", path: "/activity" },
  {
    name: "batch",
    path: "/activity",
    chains: ["ethereum", "bsc"],
    open: (page) =>
      page
        .getByRole("button", { name: /Bought 2 assets/ })
        .first()
        .click(),
  },
  { name: "wallets", path: "/wallets" },
  { name: "settings-overview", path: "/settings", chains: [] },
  { name: "settings", path: "/settings/trading", chains: [] },
  { name: "connections", path: "/settings/connections" },
  { name: "telegram", path: "/settings/notifications", chains: [] },
  { name: "integrations", path: GUIDE, chains: [] },
  {
    name: "connect-ask",
    path: GUIDE,
    chains: [],
    open: async (page) => {
      await requested(page);
      await showStep(page, "Ask for access");
    },
  },
  {
    name: "connect-done",
    path: GUIDE,
    chains: [],
    open: async (page) => {
      await requested(page);
      // The mock's own code. A Read key takes no password.
      await page.locator("#connect").getByLabel("Code").fill("klmnpqrs");
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("radio", { name: "Read" }).click();
      await button(dialog, "Approve").click();
      await page.getByText("Claude Code is connected").last().waitFor();
      await showGuide(page);
    },
  },
  { name: "connect-ssh", path: `${GUIDE}?via=ssh&ssh=me%40server&client=codex`, chains: [], open: (page) => showStep(page, "Ask for access") },
  { name: "connect-chatgpt", path: `${GUIDE}?where=app`, chains: [], open: showGuide },
  {
    name: "access-key",
    path: `${GUIDE}?where=app`,
    chains: [],
    open: async (page) => {
      await page.locator("#connect").getByRole("button", { name: "Get the code" }).click();
      await page.getByRole("dialog", { name: "Connect ChatGPT" }).waitFor();
    },
  },
];

/** Wait until the data and the lazy parts are in and nothing is still animating. */
async function settle(page) {
  // Past the start-up splash: the app's header and page are on screen (an open dialog hides them from roles, so by tag).
  await page.locator("header").first().waitFor({ state: "attached" });
  await page.locator("main").waitFor({ state: "attached" });
  await page.locator("#boot").waitFor({ state: "detached" });
  await page.waitForLoadState("networkidle");
  await page.waitForFunction(() => document.querySelectorAll('[role=status][aria-label*="oading"], [data-slot=skeleton]').length === 0, null, {
    timeout: 15_000,
  });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(1200);
}

/** Runs in the page: what is wrong with the icons in view, in words. */
function iconProblems(chains) {
  const inView = (el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth && el.checkVisibility();
  };
  const visible = (selector) => [...document.querySelectorAll(selector)].filter(inView);
  const problems = [];
  for (const img of visible("img")) if (!img.complete || img.naturalWidth === 0) problems.push(`image not loaded: ${img.getAttribute("src").slice(0, 120)}`);
  for (const icon of visible("[data-slot=token-icon]"))
    if (icon.dataset.iconKind === "initials")
      problems.push(`initials "${icon.textContent}" in place of a logo, in "${icon.parentElement.textContent.slice(0, 60)}"`);
  for (const icon of visible("[data-slot=destination-avatar]"))
    if (icon.dataset.iconKind === "monogram") problems.push(`a letter in place of a destination's icon, in "${icon.parentElement.textContent.slice(0, 60)}"`);
  // A gradient that belongs to a hidden drawing paints nothing: the Solana mark was lost that way once.
  for (const part of visible("svg [fill^='url(#']")) {
    const paint = document.getElementById(part.getAttribute("fill").slice(5, -1));
    if (!paint?.closest("svg")?.checkVisibility())
      problems.push(`a mark without its colours, in "${part.closest("svg").parentElement.outerHTML.slice(0, 120)}"`);
  }
  const shown = new Set(visible("[data-slot=chain-icon]").map((icon) => icon.dataset.chain));
  for (const chain of chains) if (!shown.has(chain)) problems.push(`no ${chain} mark in view`);
  return [...new Set(problems)];
}

const only = process.argv.slice(2);
const unknown = only.filter((name) => !SHOTS.some((s) => s.name === name));
if (unknown.length > 0) throw new Error(`No such picture: ${unknown.join(", ")}. There are: ${SHOTS.map((s) => s.name).join(", ")}`);
const shots = SHOTS.filter((s) => only.length === 0 || only.includes(s.name));

await mkdir(OUT, { recursive: true });
const server = await createServer({ root: WEB, mode: "mock", logLevel: "warn", server: { host: "127.0.0.1", port: 0, hmr: false } });
await server.listen();
const base = `http://127.0.0.1:${server.httpServer.address().port}`;
const browser = await chromium.launch();
const failed = [];

async function take(shot, theme) {
  const label = `${shot.name}${theme === "dark" ? "-dark" : ""}`;
  // A fresh context per shot: the mock starts over on every load, so each page shows the seeded data.
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
    colorScheme: theme,
    locale: "en-US",
    timezoneId: "UTC",
    reducedMotion: "reduce",
  });
  try {
    await context.addInitScript((t) => {
      localStorage.setItem("diversify-theme", t);
      localStorage.setItem("diversify-locale", "en");
    }, theme);
    const problems = new Set();
    await context.route(/\/api\/icons\//, async (route) => {
      const [chain, asset] = new URL(route.request().url()).pathname.split("/").slice(3).map(decodeURIComponent);
      const mark = await markFor(chain, asset);
      if (mark) return route.fulfill({ status: 200, ...mark });
      problems.add(`no mark for ${asset} on ${chain}`);
      return route.fulfill({ status: 404 });
    });
    const page = await context.newPage();
    page.on("pageerror", (err) => problems.add(`the page failed: ${err.message}`));
    await page.clock.setSystemTime(PAGE_TIME);
    await page.goto(`${base}${shot.path}${shot.path.includes("?") ? "&" : "?"}mock=showcase`);
    await settle(page);
    if (shot.open) {
      await shot.open(page);
      await settle(page);
    }
    // The pointer rests in a corner: nothing on the picture is hovered.
    await page.mouse.move(0, 0);
    await page.screenshot({ path: path.join(OUT, `${label}.png`) });
    for (const problem of await page.evaluate(iconProblems, shot.chains ?? ALL_CHAINS)) problems.add(problem);
    if (problems.size > 0) failed.push(`${label}:\n${[...problems].map((p) => `  - ${p}`).join("\n")}`);
    console.log(`${problems.size > 0 ? "WRONG" : "ok   "} ${label}`);
  } catch (err) {
    failed.push(`${label}:\n  - ${err.message}`);
    console.log(`WRONG ${label}`);
  } finally {
    await context.close();
  }
}

try {
  for (const shot of shots) for (const theme of ["light", "dark"]) await take(shot, theme);
} finally {
  await browser.close();
  await server.close();
}
if (failed.length > 0) {
  console.error(`\nNot every picture is right:\n${failed.join("\n")}`);
  process.exit(1);
}

const [python, ...args] = process.platform === "win32" ? ["py", "-3"] : ["python3"];
const framed = spawnSync(python, [...args, path.join(ROOT, "scripts/frame-screenshots.py"), ...shots.map((s) => s.name)], { stdio: "inherit" });
process.exit(framed.status ?? 1);
