// Captures the README screenshots from the mock panel into docs/media/screens/<name>.png and <name>-dark.png
// (1440x900 viewport, device scale 2). Frame them afterwards with `py -3 scripts/frame-screenshots.py`.
//
//   pnpm --filter @diversify/web dev:mock                      # in one terminal
//   node apps/web/scripts/capture-screens.mjs [base-url] [name…]   # default http://localhost:5173, every shot
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { chromium } from "@playwright/test";

const BASE = process.argv[2] ?? "http://localhost:5173";
const OUT = path.resolve(import.meta.dirname, "../../../docs/media/screens");

/** Each shot: the page, and what to open on it first. Names match scripts/frame-screenshots.py and the README. */
const SHOTS = [
  { name: "home", path: "/" },
  { name: "strategies", path: "/strategies" },
  {
    name: "strategy",
    path: "/strategies",
    open: (page) => page.getByRole("button", { name: "Weekly rotation from ETH and USDC", exact: true }).click(),
  },
  { name: "baskets", path: "/strategies/baskets" },
  { name: "tokens", path: "/strategies/tokens" },
  {
    name: "activity",
    path: "/activity",
    open: (page) => page.locator("main button[aria-expanded=false]").filter({ hasText: "15 USDC deposit" }).first().click(),
  },
  { name: "wallets", path: "/wallets" },
  { name: "settings", path: "/settings/trading" },
  { name: "integrations", path: "/settings/integrations" },
];

/** Wait until the data, the lazy token marks and the images are in, and nothing is still animating. */
async function settle(page) {
  // Past the start-up splash: the app's header and page are on screen.
  await page.getByRole("banner").waitFor();
  await page.locator("main").waitFor();
  await page.waitForLoadState("networkidle");
  await page
    .locator("main [role=status]")
    .first()
    .waitFor({ state: "detached", timeout: 10_000 })
    .catch(() => {});
  // Lazy images below the fold never load; only the ones on screen count.
  await page
    .waitForFunction(() => [...document.images].every((img) => img.complete || img.getBoundingClientRect().top > window.innerHeight), null, { timeout: 10_000 })
    .catch(() => {}); // An image that never comes leaves its initials: still a fair picture.
  await page.waitForTimeout(1200);
}

const browser = await chromium.launch();
await mkdir(OUT, { recursive: true });
const only = process.argv.slice(3);
for (const theme of ["light", "dark"]) {
  for (const shot of SHOTS.filter((s) => only.length === 0 || only.includes(s.name))) {
    // A fresh context per shot: the mock starts over on every load, so each page shows the seeded data.
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: theme });
    await context.addInitScript((t) => {
      localStorage.setItem("diversify-theme", t);
      localStorage.setItem("diversify-locale", "en");
    }, theme);
    const page = await context.newPage();
    await page.goto(BASE + shot.path);
    await settle(page);
    if (shot.open) {
      await shot.open(page);
      await settle(page);
    }
    const file = path.join(OUT, `${shot.name}${theme === "dark" ? "-dark" : ""}.png`);
    await page.screenshot({ path: file });
    console.log(path.relative(process.cwd(), file));
    await context.close();
  }
}
await browser.close();
