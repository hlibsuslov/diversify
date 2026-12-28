#!/usr/bin/env node
/**
 * Home's load in Chromium against a running server (serve.mjs), desktop 1440 px:
 *
 *   node scripts/data-speed/home.mjs [http://127.0.0.1:8941] [--runs=3] [--cpu=1] [--net=0] [--all] [--path=/] [--shot=<file.png>]
 *
 * `--cpu=4` slows the page's processor, `--net=4` a line of 4 Mbit/s with 100 ms, `--all` puts every block on Home. Cold: an empty cache; warm: a
 * reload. Milliseconds from the navigation: first paint, the figures in the first block, every block without a skeleton, the opening picture gone.
 */
import { createRequire } from "node:module";
import { join } from "node:path";

const { chromium } = createRequire(join(import.meta.dirname, "../../apps/web/package.json"))("@playwright/test");
const base = process.argv[2]?.startsWith("http") ? process.argv[2] : "http://127.0.0.1:8941";
const flag = (name, fallback) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split("=")[1] ?? fallback;
const [runs, cpu, mbit] = [Number(flag("runs", 3)), Number(flag("cpu", 1)), Number(flag("net", 0))];
const all = process.argv.includes("--all");
const IDS = ["status", "deposits", "holdings", "strategies", "recent", "network", "gas", "watchlist", "buysChart", "pots", "nextBuys", "feeSpend", "movers"];
const median = (list) => list.toSorted((a, b) => a - b)[Math.floor(list.length / 2)];

/** Runs in the page before anything else: notes when each thing is first true. */
function watch() {
  const seen = { cls: 0, long: 0, longest: 0 };
  window.__seen = seen;
  const note = (name) => (seen[name] ??= Math.round(performance.now()));
  new PerformanceObserver((l) =>
    l.getEntries().forEach((e) => {
      if (!e.hadRecentInput) seen.cls += e.value;
    }),
  ).observe({ type: "layout-shift", buffered: true });
  new PerformanceObserver((l) =>
    l.getEntries().forEach((e) => {
      seen.long += Math.round(e.duration);
      seen.longest = Math.max(seen.longest, Math.round(e.duration));
    }),
  ).observe({ type: "longtask", buffered: true });
  const look = () => {
    const main = document.querySelector("main");
    if (main) note("shell");
    if (main && /\$\d/.test(main.textContent)) note("figures");
    const waiting = main?.querySelector('[data-slot="skeleton"]');
    if (main && seen.figures && !waiting) note("complete");
    if (waiting) delete seen.complete;
    const boot = document.getElementById("boot");
    if (boot) seen.booted = 1;
    if (seen.booted && (!boot || boot.classList.contains("hide"))) note("splashGone");
    requestAnimationFrame(look);
  };
  look();
}

const browser = await chromium.launch();
const rows = { cold: [], warm: [] };
let requests = [];
try {
  for (let i = 0; i < runs; i++) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await context.addInitScript(
      ([ids, every]) => {
        localStorage.setItem("diversify.setup.later", "1");
        if (every) localStorage.setItem("diversify-home-layout", JSON.stringify({ v: 1, items: ids.map((id) => ({ id, size: "wide" })), hidden: [] }));
      },
      [IDS, all],
    );
    await context.addInitScript(watch);
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: cpu });
    await cdp.send("Network.enable");
    if (mbit)
      await cdp.send("Network.emulateNetworkConditions", {
        offline: false,
        latency: 100,
        downloadThroughput: (mbit * 1e6) / 8,
        uploadThroughput: (mbit * 1e6) / 8,
      });
    let bytes = 0;
    cdp.on("Network.loadingFinished", (e) => (bytes += e.encodedDataLength));
    for (const kind of ["cold", "warm"]) {
      bytes = 0;
      requests = [];
      const on = (r) => r.url().includes("/api/") && requests.push(r);
      page.on("requestfinished", on);
      if (kind === "cold") await page.goto(base + flag("path", "/"));
      else await page.reload();
      await page.waitForTimeout(cpu > 1 || mbit ? 9_000 : 4_000);
      page.off("requestfinished", on);
      const paint = await page.evaluate(() => Math.round(performance.getEntriesByName("first-contentful-paint")[0]?.startTime ?? -1));
      rows[kind].push({ ...(await page.evaluate(() => window.__seen)), paint, api: requests.length, kb: Math.round(bytes / 1024) });
      if (i === runs - 1 && kind === "cold") {
        if (flag("shot")) await page.screenshot({ path: flag("shot"), fullPage: true });
        for (const r of requests) {
          const t = r.timing();
          console.log(
            `${Math.round(t.startTime - (await page.evaluate(() => performance.timeOrigin)))} +${Math.round(t.responseEnd)} ms  ${r.url().replace(base, "")}`,
          );
        }
      }
    }
    await context.close();
  }
} finally {
  await browser.close();
}
const KEYS = ["paint", "shell", "figures", "complete", "splashGone", "long", "longest", "cls", "api", "kb"];
console.table(
  Object.fromEntries(
    Object.entries(rows).map(([kind, list]) => [
      kind,
      Object.fromEntries(KEYS.map((k) => [k, +(median(list.map((r) => r[k] ?? Number.NaN)) ?? 0).toFixed(3)])),
    ]),
  ),
);
