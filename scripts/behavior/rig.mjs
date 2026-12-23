/** What the scenarios have in hand: the program behind its HTTP API, the simulator chain, and the clock. */
import assert from "node:assert/strict";
import { dropTimers, note, now, onWrite, pass, record, sleep, watchDriver, when } from "./world.mjs";

export const PASSWORD = "correct horse battery staple";
export const NATIVE = "native";
export const E6 = 10n ** 6n;
export const E18 = 10n ** 18n;
export const COLD = "0x1111111111111111111111111111111111111111";

export class Killed extends Error {}

/** Read at the end of every scenario: the views an owner and an agent look at. */
const VIEWS = [
  "overview",
  "strategies",
  "baskets",
  "wallets",
  "executions?limit=200",
  "deposits?limit=200",
  "events?limit=500",
  "analytics",
  "portfolio",
  "activity/feed",
  "runs",
  "settings",
  "errors",
  "primary-wallets",
  "transfer-requests",
  "crosschain/bridges",
  "diagnostics/assets",
  "diagnostics/books",
  "diagnostics/providers",
  "diagnostics/reconciliation",
  "diagnostics/reconciliation/repair-plan",
  "whoami",
];
const STRATEGY_VIEWS = ["", "/funding", "/readiness", "/preflight", "/plan-state", "/close-preview", "/basket-changes"];
const WALLET_VIEWS = ["balances", "gas", "residuals", "token-accounts"];

export class Rig {
  facts = {};
  tables = null;
  life = null;
  #dir;
  #env = {};
  /** The chains outlive the process: they are put into every new life of it. */
  #chains = new Map();
  #tokens = 0;

  constructor(code, dir, root) {
    this.code = code;
    this.#dir = dir;
    this.root = root;
    const [usd, btc, eth, doge, rug] = code.simulator.MOCK_TOKENS.map((t) => t.address);
    Object.assign(this, { usd, btc, eth, doge, rug });
  }

  // ---------------- the process ----------------

  /** `prepare`: runs on the made app before it starts (a scenario's own chains). */
  async boot(env = {}, prepare = null) {
    this.#env = env;
    this.prepare = prepare;
    const { createApp, buildServer, loadConfig } = this.code;
    const life = { alive: true };
    this.life = life;
    const app = await createApp(
      loadConfig({
        DIVERSIFY_DATA_DIR: this.#dir,
        DIVERSIFY_CHAINS: "mock",
        DIVERSIFY_AUTH: "none",
        DIVERSIFY_PARALLEL_LEGS: "true",
        DIVERSIFY_SWEEP: "true",
        DIVERSIFY_WEB_DIR: this.#dir,
        ...env,
      }),
    );
    this.app = app;
    this.chain = this.adopt("mock", app.chains.mock, life);
    prepare?.(app, life);
    this.server = await buildServer(app);
    await when(this.server.ready(), "the server's start");
    await when(app.start(), "the engine's start");
  }

  /** A driver of a new life takes over what its chain holds: money and transactions do not go with the process. */
  adopt(name, driver, life = this.life) {
    const before = this.#chains.get(name);
    if (before) for (const [key, value] of Object.entries(before)) if (typeof value !== "function") driver[key] = value;
    this.#chains.set(name, driver);
    return watchDriver(driver, () => life.alive);
  }

  /** Dies at once, in the middle of whatever it does, and starts again on the same data. */
  async kill() {
    this.life.alive = false;
    dropTimers();
    onWrite.before = onWrite.after = onWrite.exec = null;
    const { db } = this.app.store;
    if (db.isTransaction) db.exec("ROLLBACK");
    db.close();
    note("killed");
    await this.boot(this.#env, this.prepare);
  }

  /** Dies at the `n`th write from now. True once it did; false when `ms` passed and there were fewer writes. */
  async killAtWrite(n, ms) {
    let left = n;
    let died = false;
    const refuse = () => {
      if (died) throw new Killed("the process is gone");
    };
    onWrite.before = refuse;
    onWrite.exec = (word) => {
      if (word !== "ROLLBACK") refuse();
    };
    onWrite.after = () => {
      if (--left > 0) return;
      died = true;
      this.life.alive = false;
      throw new Killed("the process is gone");
    };
    for (const until = now() + ms; !died && now() < until; ) await pass(50);
    onWrite.before = onWrite.after = onWrite.exec = null;
    if (died) await this.kill();
    return died;
  }

  // ---------------- the API ----------------

  async call(method, url, body, { key, status = 200 } = {}) {
    const answer = await when(
      this.server.inject({
        method,
        url: `/api/${url}`,
        ...(body === undefined ? {} : { payload: body }),
        ...(key ? { headers: { authorization: `Bearer ${key}` } } : {}),
      }),
      `${method} ${url}`,
    );
    const json = answer.body === "" ? null : answer.json();
    record.api.push({ call: `${method} ${url}`, body: body ?? null, key: Boolean(key), status: answer.statusCode, answer: json });
    if (status !== null) assert.equal(answer.statusCode, status, `${method} ${url}: ${answer.body.slice(0, 600)}`);
    return json;
  }
  get = (url, o) => this.call("GET", url, undefined, o);
  post = (url, body, o) => this.call("POST", url, body, o);
  put = (url, body, o) => this.call("PUT", url, body, o);
  patch = (url, body, o) => this.call("PATCH", url, body, o);

  /** The same, without waiting for it: for requests that meet. */
  start(method, url, body, o = {}) {
    return this.call(method, url, body, { status: null, ...o });
  }

  pass = pass;
  sleep = sleep;
  minutes = (n) => pass(n * 60_000);

  // ---------------- a small world to act in ----------------

  /** An open vault and a wallet with coin for its fees. */
  async wallet(label = "Deposits", coin = E18) {
    if (!this.app.vault.initialized) await this.post("vault/init", { password: PASSWORD });
    const wallet = await this.post("wallets", { mode: "generate", chain: "mock", label });
    if (coin > 0n) this.chain.injectDeposit(wallet.address, NATIVE, coin);
    await pass(5_000);
    return wallet;
  }

  /** `items`: [token, percent]. */
  basket(items, over = {}) {
    return this.post("baskets", this.basketBody(items, over));
  }
  basketBody(items, over = {}) {
    return { name: "Basket", chain: "mock", items: items.map(([token, percent, more]) => ({ token, weightBps: percent * 100, ...more })), ...over };
  }

  async strategy(wallet, items, over = {}) {
    const basket = await this.basket(items);
    return this.post("strategies", this.strategyBody(wallet, basket, over));
  }
  strategyBody(wallet, basket, over = {}) {
    return {
      name: "Strategy",
      enabled: true,
      walletId: wallet.id,
      percentBps: 10_000,
      triggerAssets: [this.usd],
      allocation: { mode: "basket", basketId: basket.id },
      maxAssetsPerBuy: "all",
      ...over,
    };
  }

  /** Tokens beyond the simulator's five. */
  token(priceUsd = 10, over = {}) {
    const n = ++this.#tokens;
    const address = `0x${(0xb000 + n).toString(16).padStart(40, "0")}`;
    this.code.simulator.registerMockToken({ address, symbol: `T${n}`, name: `Token ${n}`, decimals: 18, priceUsd, ...over });
    return address;
  }

  /** Dollars that arrive on a wallet from outside. */
  pay(wallet, dollars, asset = this.usd) {
    return this.chain.injectDeposit(wallet.address, asset, BigInt(Math.round(dollars * 1e6)));
  }

  allow(address = COLD, label = "Cold wallet") {
    return this.post("address-book", { chain: "mock", address, label, password: PASSWORD });
  }

  /** What happened to the trades so far, oldest first: `auto_buy confirmed`. */
  async trades() {
    const { items } = await this.get("executions?limit=200");
    return items.reverse();
  }
  async outcome() {
    return (await this.trades()).map((e) => `${e.kind} ${e.status}`);
  }

  /**
   * What a scenario claims to have reached. Checked, so that a scenario which quietly stopped doing its job fails instead of comparing
   * two runs of nothing.
   */
  reached(what, ok, detail) {
    this.facts[what] = detail ?? true;
    assert.ok(ok, `not reached: ${what} ${JSON.stringify(detail ?? "")}`);
  }

  // ---------------- the end ----------------

  /** Everything the database holds, in the order it was written. */
  dump() {
    const { db } = this.app.store;
    const names = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all();
    return Object.fromEntries(
      names.map(({ name }) => [
        name,
        db
          .prepare(`SELECT * FROM "${name}"`)
          .all()
          .map((row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, v instanceof Uint8Array ? `bytes:${Buffer.from(v).toString("hex")}` : v]))),
      ]),
    );
  }

  /** The files can go. */
  close() {
    this.life.alive = false;
    dropTimers();
    onWrite.before = onWrite.after = onWrite.exec = null;
    if (this.app.store.db.isOpen) this.app.store.db.close();
  }

  /** Reads every view, then the tables; nothing is running any more. */
  async finish() {
    for (const view of VIEWS) await this.get(view, { status: null });
    const { items: executions } = await this.get("executions?limit=200");
    for (const e of executions.slice(0, 10)) await this.get(`activity/trace/${e.id}`, { status: null });
    for (const s of await this.get("strategies")) for (const view of STRATEGY_VIEWS) await this.get(`strategies/${s.id}${view}`, { status: null });
    for (const w of await this.get("wallets")) for (const view of WALLET_VIEWS) await this.get(`wallets/${w.id}/${view}`, { status: null });
    this.tables = this.dump();
  }
}
