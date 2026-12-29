#!/usr/bin/env node
/**
 * Fills an empty data directory with a synthetic history, through the real migrations (docs/design/data-speed.md):
 *
 *   node scripts/data-speed/seed.mjs <data dir> [--days=365] [--legs=4] [--tokens=30] [--strategies=15]
 *
 * One batch a day per strategy, `legs` buys each. The first 30 days are test (paper) buys, the rest real; every third strategy forwards
 * what it buys; 2% fail; two strategies and one wallet are removed; 8% of the daily prices are missing. Prints the true sums as JSON, so
 * that an answer of the API can be checked against them. A year of small buys is the default; `--days=1095 --legs=13` is ten times that.
 */
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { openDb, closeDb } from "../../apps/server/src/db/db.ts";
import { Store } from "../../apps/server/src/db/store.ts";
import { StrategyInput } from "../../packages/shared/src/index.ts";

const dir = process.argv[2];
const flag = (name, fallback) => Number(process.argv.find((a) => a.startsWith(`--${name}=`))?.split("=")[1] ?? fallback);
if (!dir || dir.startsWith("--")) {
  console.error("node scripts/data-speed/seed.mjs <data dir> [--days=365] [--legs=4] [--tokens=30] [--strategies=15]");
  process.exit(2);
}
const [DAYS, LEGS, TOKENS, STRATEGIES] = [flag("days", 365), flag("legs", 4), flag("tokens", 30), flag("strategies", 15)];
const PAPER_DAYS = 30;
const CATALOG = 10_000;
const DAY = 86_400_000;
const path = join(dir, "diversify.sqlite");
if (existsSync(path)) throw new Error(`${path} exists: give an empty directory`);
mkdirSync(dir, { recursive: true });

let state = 42;
const random = () => {
  state = (state * 1664525 + 1013904223) % 4294967296;
  return state / 4294967296;
};
const letters = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const text = (n) => Array.from({ length: n }, () => letters[Math.floor(random() * letters.length)]).join("");
const hex = (n) => Array.from({ length: n }, () => "0123456789abcdef"[Math.floor(random() * 16)]).join("");
const uuid = () => `${hex(8)}-${hex(4)}-4${hex(3)}-8${hex(3)}-${hex(12)}`;
const iso = (ms) => new Date(ms).toISOString();

const db = openDb(path);
const store = new Store(db);
db.exec("PRAGMA synchronous = OFF; BEGIN");
const now = Date.now();
const midnight = now - (now % DAY);

/** 32 random bytes in base58: the API refuses anything else as a Solana address. */
function solanaKey() {
  let n = BigInt(`0x1${hex(63)}`);
  let out = "";
  for (; n > 0n; n /= 58n) out = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"[Number(n % 58n)] + out;
  return out;
}
const STABLE = { solana: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", bsc: "0x55d398326f99059ff775485246999027b3197955" };
const DECIMALS = { solana: 9, bsc: 18 };
const SYMBOLS = ["SOL", "JUP", "BONK", "PYTH", "RAY", "NVDAx", "TSLAx", "SPYx", "QQQx", "GLDx", "BNB", "CAKE", "ETH", "BTCB", "LINK"];
const seedToken = db.prepare(
  `INSERT INTO tokens (chain, address, symbol, name, decimals, sources, verified, tags, market, liquidity_usd, volume24h_usd, price_usd, asset_class, updated_at)
   VALUES (?, ?, ?, ?, ?, '["test"]', 1, '[]', ?, ?, ?, ?, 'crypto', ?)`,
);
const addToken = (chain, address, symbol, decimals, priceUsd) =>
  seedToken.run(
    chain,
    address,
    symbol,
    `${symbol} token`,
    decimals,
    JSON.stringify({
      ...{ priceUsd, liquidityUsd: 2e6, volume24hUsd: 5e5, updatedAt: iso(now) },
      ...{ fdvUsd: null, marketCapUsd: null, priceChange24hPct: null, pairCreatedAt: null, topPairUrl: null },
    }),
    2e6,
    5e5,
    priceUsd,
    iso(now),
  );
addToken("solana", STABLE.solana, "USDC", 6, 1);
addToken("bsc", STABLE.bsc, "USDT", 18, 1);

// Prices walk from the first day to today; the last one is the market price now.
const tokens = { solana: [], bsc: [] };
const putDay = db.prepare("INSERT INTO price_days (chain, address, day, price_usd, source) VALUES (?, ?, ?, ?, 'defillama')");
for (let i = 0; i < TOKENS; i++) {
  const chain = i % 3 === 2 ? "bsc" : "solana";
  const address = chain === "bsc" ? `0x${hex(40)}` : solanaKey();
  const prices = [];
  let price = 10 ** (random() * 4 - 1.5);
  for (let d = DAYS; d >= 0; d--) {
    price *= 1 + (random() - 0.49) * 0.06;
    prices[d] = price;
    if (d > 0 && random() > 0.08) putDay.run(chain, address, iso(midnight - d * DAY).slice(0, 10), price);
  }
  addToken(chain, address, SYMBOLS[i] ?? `TKN${i}`, DECIMALS[chain], prices[0]);
  db.prepare("INSERT INTO price_days_asked (chain, address, from_day, to_day) VALUES (?, ?, ?, ?)").run(
    chain,
    address,
    iso(midnight - DAYS * DAY).slice(0, 10),
    iso(midnight - DAY).slice(0, 10),
  );
  tokens[chain].push({ address, prices });
}
for (let i = 0; i < CATALOG; i++) addToken(i % 2 ? "solana" : "bsc", i % 2 ? solanaKey() : `0x${hex(40)}`, `CAT${i}`, 9, random() * 10);

const addWallet = db.prepare(
  "INSERT INTO wallets (id, chain, address, label, role, enabled, created_at, key_source) VALUES (?, ?, ?, ?, 'deposit', 1, ?, 'watch')",
);
const begun = iso(midnight - DAYS * DAY);
const strategies = Array.from({ length: STRATEGIES }, (_, i) => {
  const chain = i % 3 === 2 ? "bsc" : "solana";
  const walletId = uuid();
  addWallet.run(walletId, chain, chain === "bsc" ? `0x${hex(40)}` : solanaKey(), `Wallet ${i + 1}`, begun);
  const own = Array.from({ length: Math.min(LEGS, tokens[chain].length) }, (_, k) => tokens[chain][(i + k) % tokens[chain].length]);
  const weight = Math.floor(10_000 / own.length);
  const items = own.map((t, k) => ({ token: t.address, weightBps: k === 0 ? 10_000 - weight * (own.length - 1) : weight }));
  const basket = store.saveBasket(null, { name: `Basket ${i + 1}`, chain, description: "", sector: "", items });
  const s = store.saveStrategy(
    null,
    chain,
    StrategyInput.parse({
      name: `Strategy ${i + 1}`,
      enabled: true,
      walletId,
      triggerAssets: [STABLE[chain]],
      percentBps: 10_000,
      allocation: { mode: "basket", basketId: basket.id },
      maxAssetsPerBuy: "all",
    }),
  );
  return { ...s, own, basketId: basket.id, forwards: i % 3 === 0 };
});

const addDeposit = db.prepare(
  `INSERT INTO deposits (id, chain, wallet_id, tx_hash, log_index, asset, amount, from_address, block_number, block_time, status, usd_value, simulated, detected_at)
   VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, ?, 'confirmed', ?, ?, ?)`,
);
const addCredit = db.prepare(
  "INSERT INTO credits (id, strategy_id, wallet_id, deposit_id, asset, amount, batch_id, simulated, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
);
const addBatch = db.prepare("INSERT INTO batches (id, strategy_id, basket_id, total_usd, plan, created_at) VALUES (?, ?, ?, ?, ?, ?)");
const addExecution = db.prepare(
  `INSERT INTO executions (id, kind, mode, status, chain, wallet_id, strategy_id, batch_id, parent_id, asset_in, asset_out, amount_in, expected_out, min_out, actual_out,
     dex, route, price_impact_bps, usd_value, params, quote, txs, tx_hash, fee_native, fee_usd, error, attempts, created_at, updated_at, delivery, confirmed_at)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'jupiter', 'USDC → token', 12, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
);
// As long as the real ones (docs/PERFORMANCE.md: about 4 KB a row, most of it the quote and the signed transaction).
const filler = Array.from({ length: 64 }, () => text(1700));
const units = (n, decimals) => (BigInt(Math.round(n * 1e9)) * 10n ** BigInt(decimals)) / 1_000_000_000n;
const truth = {
  live: { buys: 0, usd: 0, fees: 0, failed: 0 },
  paper: { buys: 0, usd: 0, fees: 0, failed: 0 },
  deposits: { live: 0, paper: 0, liveUsd: 0, paperUsd: 0 },
  valueNow: 0,
};

function buy(s, t, d, at, batchId, usd, mode) {
  const status = random() < 0.02 ? "failed" : "confirmed";
  const dec = DECIMALS[s.chain];
  const quantity = usd / t.prices[d];
  const [id, out, fee] = [uuid(), units(quantity, dec), 0.004 + random() * 0.02];
  const pad = filler[Math.floor(random() * filler.length)];
  const signature = text(88);
  addExecution.run(
    id,
    "auto_buy",
    mode,
    status,
    s.chain,
    s.walletId,
    s.id,
    batchId,
    null,
    STABLE[s.chain],
    t.address,
    String(units(usd, s.chain === "bsc" ? 18 : 6)),
    String(out),
    String((out * 99n) / 100n),
    status === "confirmed" ? String(out) : null,
    usd,
    JSON.stringify({
      potAmountIn: String(units(usd, 6)),
      slippageBps: 100,
      maxPriceImpactBps: 300,
      outMeasured: true,
      swapRoute: { router: solanaKey(), delivery: "direct" },
      builtFee: { fee: "5000", level: "economy", at },
    }),
    JSON.stringify({ dex: "jupiter", payload: { swapTransaction: pad }, quotedAt: at }),
    mode === "live"
      ? JSON.stringify([{ label: "swap", state: "confirmed", signed: { hash: signature, raw: pad }, fee: "5000", sentAt: at, signedAt: at }])
      : "[]",
    mode === "live" ? signature : null,
    "5000",
    status === "confirmed" ? fee : null,
    status === "failed" ? "Price moved past the slippage" : null,
    iso(at),
    iso(at + 9000),
    s.forwards ? "forward" : "none",
    status === "confirmed" ? iso(at + 9000) : null,
  );
  const sum = truth[mode];
  if (status === "failed") return void sum.failed++;
  sum.buys++;
  sum.usd += usd;
  sum.fees += fee;
  if (mode === "live") truth.valueNow += quantity * t.prices[0];
  if (s.forwards)
    addExecution.run(
      uuid(),
      "forward",
      mode,
      "confirmed",
      s.chain,
      s.walletId,
      s.id,
      null,
      id,
      t.address,
      t.address,
      String(out),
      String(out),
      String(out),
      String(out),
      usd,
      "{}",
      null,
      mode === "live" ? JSON.stringify([{ label: "transfer", state: "confirmed", signed: { hash: text(88), raw: pad.slice(0, 600) }, fee: "5000" }]) : "[]",
      null,
      "5000",
      0.001,
      null,
      iso(at + 9000),
      iso(at + 15000),
      null,
      iso(at + 15000),
    );
}

let height = 1_000_000;
for (let d = DAYS; d >= 0; d--)
  for (const [i, s] of strategies.entries()) {
    const at = midnight - d * DAY + Math.floor(((i + 0.5) / STRATEGIES) * (d === 0 ? now - midnight : DAY));
    const mode = d > DAYS - PAPER_DAYS ? "paper" : "live";
    const usd = Math.round((3 + random() * 7) * LEGS * 100) / 100;
    const [batchId, depositId] = [uuid(), uuid()];
    const amount = String(units(usd, s.chain === "bsc" ? 18 : 6));
    addDeposit.run(
      depositId,
      s.chain,
      s.walletId,
      text(88),
      STABLE[s.chain],
      amount,
      solanaKey(),
      String(height++),
      Math.floor(at / 1000),
      usd,
      mode === "paper" ? 1 : 0,
      iso(at - 60_000),
    );
    addBatch.run(
      batchId,
      s.id,
      s.basketId,
      usd,
      JSON.stringify({ legs: s.own.map((t) => ({ token: t.address, usd: usd / s.own.length })), cashKeptUsd: 0, reason: "deposit" }),
      iso(at),
    );
    addCredit.run(uuid(), s.id, s.walletId, depositId, STABLE[s.chain], amount, batchId, mode === "paper" ? 1 : 0, iso(at - 60_000));
    truth.deposits[mode]++;
    truth.deposits[`${mode}Usd`] += usd;
    for (const t of s.own) buy(s, t, d, at, batchId, usd / s.own.length, mode);
  }

const addEvent = db.prepare("INSERT INTO events (ts, level, type, message, data) VALUES (?, ?, ?, ?, ?)");
const events = Math.min(50_000, DAYS * STRATEGIES * LEGS * 6);
for (let i = 0; i < events; i++)
  addEvent.run(
    iso(now - (events - i) * ((30 * DAY) / events)),
    i % 40 ? "info" : "warn",
    ["executor.confirmed", "executor.timing", "scheduler.batch", "monitor.deposit"][i % 4],
    `Event ${i} ${text(60)}`,
    JSON.stringify({ executionId: uuid(), batchId: uuid(), detail: text(120) }),
  );
// Removed ones stay in the history (ADR 0029).
for (const s of strategies.slice(-2)) {
  store.setStrategyLifecycle(s.id, "archived");
  store.removeStrategy(s.id);
}
store.removeWallet(strategies.at(-1).walletId);
db.exec("COMMIT");
const count = (table) => Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n);
const rows = Object.fromEntries(["executions", "batches", "deposits", "credits", "events", "tokens", "price_days"].map((t) => [t, count(t)]));
closeDb(db);
console.log(JSON.stringify({ rows, truth }, null, 1));
