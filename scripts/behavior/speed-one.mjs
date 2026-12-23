/** One measurement for speed.mjs, on the real clock: `node speed-one.mjs <root> start|batch|reads`, answered as a line of JSON. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const [root, what] = process.argv.slice(2);
const began = performance.now();
for (const method of ["log", "info", "warn", "error"]) console[method] = () => {};
globalThis.fetch = async () => {
  throw new TypeError("fetch failed");
};
const src = (path) => import(pathToFileURL(join(root, "apps/server/src", path)).href);
const { createApp } = await src("app.ts");
const { buildServer } = await src("api/http.ts");
const { loadConfig } = await src("config.ts");
const { MOCK_TOKENS, registerMockToken } = await src("chains/mock/driver.ts");

const OPERATIONS = 10_000;
const BUYS = 20;
const READS = 25;
const dir = mkdtempSync(join(tmpdir(), "speed-"));
const app = await createApp(
  loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_WEB_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none", DIVERSIFY_PARALLEL_LEGS: "true" }),
);
const server = await buildServer(app);
await server.ready();
await app.start();
const started = performance.now() - began;

const call = async (method, url, payload) => {
  const res = await server.inject({ method, url: `/api/${url}`, payload });
  if (res.statusCode !== 200) throw new Error(`${method} ${url}: ${res.statusCode} ${res.body}`);
  return res.json();
};
const round = (n) => Math.round(n * 10) / 10;
const usd = MOCK_TOKENS[0].address;

/** A wallet with coin and a strategy for `count` tokens; the milliseconds until all of a deposit is bought, and the processor's. */
async function buy(count) {
  const tokens = Array.from({ length: count }, (_, i) => {
    const address = `0x${(0xb000 + i).toString(16).padStart(40, "0")}`;
    registerMockToken({ address, symbol: `T${i}`, name: `Token ${i}`, decimals: 18, priceUsd: 10 });
    return address;
  });
  await call("POST", "vault/init", { password: "correct horse battery staple" });
  const wallet = await call("POST", "wallets", { mode: "generate", chain: "mock", label: "Deposits" });
  const basket = await call("POST", "baskets", { name: "Basket", chain: "mock", items: tokens.map((token) => ({ token, weightBps: 10_000 / count })) });
  await call("POST", "strategies", {
    name: "Strategy",
    enabled: true,
    walletId: wallet.id,
    percentBps: 10_000,
    triggerAssets: [usd],
    allocation: { mode: "basket", basketId: basket.id },
    maxAssetsPerBuy: "all",
  });
  app.chains.mock.maxParallelBuys = 4;
  app.chains.mock.injectDeposit(wallet.address, "native", 10n ** 18n);
  await new Promise((resolve) => setTimeout(resolve, 1_500));
  app.chains.mock.injectDeposit(wallet.address, usd, BigInt(count) * 50_000_000n);
  const bought = () => app.store.db.prepare("SELECT count(*) AS n FROM executions WHERE status = 'confirmed'").get().n;
  const planned = () => app.store.db.prepare("SELECT count(*) AS n FROM executions").get().n;
  while (planned() === 0) await new Promise((resolve) => setTimeout(resolve, 1));
  const [from, cpu] = [performance.now(), process.cpuUsage()];
  while (bought() < count) await new Promise((resolve) => setTimeout(resolve, 5));
  const used = process.cpuUsage(cpu);
  return { "20 buys, ms": round(performance.now() - from), "20 buys, processor ms": round((used.user + used.system) / 1_000) };
}

/** The database after years of use: one real buy, copied with other ids, days and tokens. */
function age() {
  const { db } = app.store;
  const [row] = db.prepare("SELECT * FROM executions WHERE status = 'confirmed' LIMIT 1").all();
  const columns = Object.keys(row);
  const insert = db.prepare(`INSERT INTO executions (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`);
  const tokens = db.prepare("SELECT DISTINCT asset_out FROM executions").all();
  db.exec("BEGIN");
  for (let i = 0; i < OPERATIONS; i++) {
    const at = new Date(Date.now() - (i + 1) * 3_600_000).toISOString();
    const over = {
      id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
      created_at: at,
      updated_at: at,
      batch_id: null,
      asset_out: tokens[i % tokens.length].asset_out,
    };
    insert.run(...columns.map((c) => (c in over ? over[c] : row[c])));
  }
  db.exec("COMMIT");
}

let result;
if (what === "start") result = { "start, ms": round(started), "memory after the start, MB": round(process.memoryUsage().rss / 2 ** 20) };
if (what === "batch") result = await buy(BUYS);
if (what === "reads") {
  await buy(BUYS);
  age();
  result = {};
  for (const url of ["portfolio", "overview"]) {
    const times = [];
    for (let i = 0; i < READS; i++) {
      const from = performance.now();
      await call("GET", url);
      times.push(performance.now() - from);
    }
    result[`GET /api/${url}, 10,000 operations, ms`] = round(times.sort((a, b) => a - b)[Math.floor(READS / 2)]);
  }
  result["memory after them, MB"] = round(process.memoryUsage().rss / 2 ** 20);
}
rmSync(dir, { recursive: true, force: true });
process.stdout.write(`${JSON.stringify(result)}\n`, () => process.exit(0));
