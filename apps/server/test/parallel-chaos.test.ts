import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { NATIVE, type Strategy, type Wallet } from "@diversify/shared";
import { buildServer } from "../src/api/http.ts";
import { createApp, type App } from "../src/app.ts";
import { MOCK_TOKENS, registerMockToken, type MockDriver } from "../src/chains/mock/driver.ts";
import type { PreparedTx, SecretKey, SignedTx, SignOptions } from "../src/chains/types.ts";
import { loadConfig } from "../src/config.ts";
import { BOOK_KEY } from "../src/engine/address-book.ts";
import { Executor } from "../src/engine/executor.ts";

/**
 * Batches whose legs run in parallel, in random order, with everything that can go wrong (ADR 0015): the process is killed between
 * any two writes or requests, sends fail before or after the network took the transaction, transactions land late, revert or are dropped, the
 * emergency stop goes on and off. The chain below keeps its own account of what was signed and what landed, and is checked at every step.
 */

const COLD = "0x1111111111111111111111111111111111111111";
const mUSD = MOCK_TOKENS[0]!.address;
const E6 = 10n ** 6n;
const E18 = 10n ** 18n;
/** How long a signed transaction can land, ms (Solana: about 150 blocks). */
const VALID_MS = 60_000;

const random = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
};

class Killed extends Error {}

let dir: string;
let app: App;
let server: FastifyInstance;
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-22T10:00:00Z"));
  dir = mkdtempSync(join(tmpdir(), "diversify-chaos-"));
  app = await createApp(
    loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none", DIVERSIFY_PARALLEL_LEGS: "true", DIVERSIFY_SWEEP: "true" }),
  );
  server = await buildServer(app);
  await post("/api/vault/init", { password: "correct horse battery staple" });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await server.close();
  app.stop();
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true });
});

async function post<T>(url: string, payload: object): Promise<T> {
  const res = await server.inject({ method: "POST", url, payload });
  expect(res.statusCode, res.body).toBeLessThan(300);
  return res.json() as T;
}

interface Sent {
  signed: SignedTx;
  payload: Record<string, string>;
  /** What it does, once for good: a second one of these must never be able to land. */
  jobs: string[];
  validUntil: number;
  /** When it lands, once the network has it; Infinity: dropped. Null: the network never got it. */
  landsAt: number | null;
  landed: boolean;
  left: boolean;
  /** Nodes that are behind say it is over, whatever became of it. */
  hidden: boolean;
}

const isForward = (p: Record<string, string>) => p.type === "transfer" || p.type === "sweep";

/** The network between the engine and the simulator: transactions wait in it, and it remembers all of them. */
class Net {
  readonly txs = new Map<string, Sent>();
  readonly problems: string[] = [];
  calm = false;
  peak = 0;
  widest = 0;
  private chain: MockDriver;
  private wallet: string;
  private rand: () => number;
  private stopped: () => boolean;
  private real;
  constructor(chain: MockDriver, wallet: string, rand: () => number, stopped: () => boolean) {
    this.chain = chain;
    this.wallet = wallet;
    this.rand = rand;
    this.stopped = stopped;
    this.real = {
      sign: chain.sign.bind(chain),
      broadcast: chain.broadcast.bind(chain),
      status: chain.getTxStatus.bind(chain),
      balance: chain.getBalance.bind(chain),
    };
  }

  open(): Sent[] {
    return [...this.txs.values()].filter((t) => !t.landed && t.validUntil > Date.now());
  }

  async sign(tx: PreparedTx, key: SecretKey, opts?: SignOptions): Promise<SignedTx> {
    const signed = await this.real.sign(tx, key, opts);
    const payload = tx.payload as Record<string, string>;
    if (!app.vault.unlocked) this.problems.push(`signed while the vault was locked: ${tx.label}`);
    if (!app.store.listWallets().find((w) => w.address === this.wallet)?.enabled) this.problems.push(`signed while the wallet was disabled: ${tx.label}`);
    if (isForward(payload) && !app.store.getKv<{ address: string }[]>(BOOK_KEY)?.some((b) => b.address === COLD))
      this.problems.push(`signed a transfer while the recipient was out of the address book: ${payload.type}`);
    // What was bought may still go to its owner during the stop.
    if (this.stopped() && !isForward(payload)) this.problems.push(`signed during the emergency stop: ${tx.label}`);
    const sweep = payload.type === "sweep" ? (JSON.parse(payload.items!) as { asset: string }[]).map((i) => i.asset) : [];
    const jobs =
      sweep.length > 0 ? sweep.map((a) => `transfer:>${a}`) : [`${payload.type}:${payload.assetIn ?? ""}>${payload.assetOut ?? payload.asset ?? ""}`];
    this.widest = Math.max(this.widest, sweep.length);
    this.txs.set(signed.hash, {
      signed,
      payload,
      jobs,
      validUntil: Date.now() + VALID_MS,
      landsAt: null,
      landed: false,
      left: false,
      hidden: !this.calm && this.rand() < 0.15,
    });
    return signed;
  }

  /** Called with every transaction the engine has stored: from then on it may be sent, and counts. */
  async check(stored: ReadonlySet<string>): Promise<void> {
    const live = this.open().filter((t) => stored.has(t.signed.hash) || t.landsAt !== null);
    const spends = live.filter((t) => t.payload.type === "swap");
    this.peak = Math.max(this.peak, spends.length);
    const sum = spends.reduce((s, t) => s + BigInt(t.payload.amountIn!), 0n);
    const held = await this.real.balance(this.wallet, mUSD);
    if (sum > held) this.problems.push(`open buys spend ${sum}, the wallet holds ${held}`);
    for (const t of [...spends, ...live.filter((x) => isForward(x.payload))]) {
      const same = [...this.txs.values()].filter(
        (o) => o !== t && o.jobs.some((j) => t.jobs.includes(j)) && (o.landed || live.includes(o)) && !this.reverted.has(o.signed.hash),
      );
      if (same.length > 0) this.problems.push(`signed twice: ${t.jobs}`);
    }
  }
  readonly reverted = new Set<string>();

  /** The moment the engine lets a transaction go; the request itself takes a while. */
  leaves(signed: SignedTx): void {
    const t = this.txs.get(signed.hash);
    if (!t || t.left) return;
    t.left = true;
    if (this.stopped() && !isForward(t.payload)) this.problems.push("sent for the first time during the emergency stop");
  }

  async broadcast(signed: SignedTx): Promise<undefined> {
    const t = this.txs.get(signed.hash);
    if (!t) throw new Error("unknown transaction");
    const r = this.calm ? 1 : this.rand();
    if (r < 0.08) throw new Error("fetch failed"); // before the network took it
    if (t.landsAt === null || t.landsAt === Infinity) {
      const how = this.calm ? 0 : this.rand();
      t.landsAt = how < 0.6 ? Date.now() + this.rand() * 4_000 : how < 0.8 ? Date.now() + this.rand() * VALID_MS * 1.2 : Infinity;
    }
    if (r < 0.16) throw new Error("socket hang up"); // after it took it
  }

  async advance(ms: number): Promise<void> {
    vi.setSystemTime(Date.now() + ms);
    for (const t of this.txs.values()) {
      if (t.landed || t.landsAt === null || t.landsAt > Date.now() || t.landsAt >= t.validUntil) continue;
      t.landed = true;
      if (!this.calm && this.rand() < 0.08) {
        this.chain.failNextTxs = 1;
        this.reverted.add(t.signed.hash);
      }
      await this.real.broadcast(t.signed);
      for (const asset of [mUSD, NATIVE, t.payload.asset ?? mUSD])
        if ((await this.real.balance(this.wallet, asset)) < 0n) this.problems.push(`the balance of ${asset} went below zero`);
    }
  }

  async status(signed: SignedTx, watch?: { owner: string; asset: string }) {
    const t = this.txs.get(signed.hash);
    if (t?.hidden && !this.calm) return { state: "expired" as const };
    if (!t?.landed) return t && t.validUntil > Date.now() ? { state: "pending" as const } : { state: "expired" as const };
    return this.real.status(signed, watch);
  }

  async neverLands(signed: SignedTx): Promise<boolean> {
    const t = this.txs.get(signed.hash);
    return !t || (!t.landed && t.validUntil <= Date.now());
  }
}

async function run(
  seed: number,
  o: { legs: number; short?: boolean; sweep?: boolean; oneByOne?: boolean; killAt?: number; owner?: boolean; offLater?: boolean },
) {
  const rand = random(seed);
  const chain = app.chains.mock;
  chain.maxParallelBuys = o.oneByOne ? 1 : 4;
  chain.sweepMax = o.sweep ? 6 : 0;
  const wallet = await post<Wallet>("/api/wallets", { mode: "generate", chain: "mock", label: `W${seed}` });
  const book = [{ id: "00000000-0000-4000-8000-000000000001", chain: "mock", address: COLD, label: "Cold", createdAt: new Date().toISOString() }];
  app.store.setKv(BOOK_KEY, book);
  chain.injectDeposit(wallet.address, NATIVE, E18);
  const tokens = Array.from({ length: o.legs }, (_, i) => `0x${(seed * 100 + i + 0xb000).toString(16).padStart(40, "0")}`);
  tokens.forEach((address, i) => registerMockToken({ address, symbol: `C${i}`, name: `Chaos ${i}`, decimals: 18, priceUsd: 10 }));
  const strategy = await batchStrategy(wallet.id, tokens);
  const deposit = BigInt(o.legs) * 10n * E6;
  await app.monitor.tick("mock");
  chain.injectDeposit(wallet.address, mUSD, deposit);
  await app.monitor.tick("mock");
  vi.setSystemTime(Date.now() + 60_000);
  await app.scheduler.tick();
  // Money that left the wallet behind the engine's back: the last legs find less than they were planned with.
  if (o.sweep) {
    // One token never goes with others, another only shows it in the simulation.
    if (rand() < 0.5) chain.sendsAlone.add(tokens[0]!);
    if (rand() < 0.5) chain.failsInSweep.add(tokens[1]!);
  }
  if (o.short) (chain as unknown as { debit(w: string, a: string, n: bigint): void }).debit(wallet.address, mUSD, deposit / 3n);

  const net = new Net(chain, wallet.address, rand, () => app.store.getSettings().killSwitch);
  vi.spyOn(chain, "sign").mockImplementation((...a) => net.sign(...a));
  vi.spyOn(chain, "broadcast").mockImplementation((s) => net.broadcast(s));
  vi.spyOn(chain, "getTxStatus").mockImplementation((...a) => net.status(...a) as ReturnType<MockDriver["getTxStatus"]>);
  vi.spyOn(chain, "provesNeverLanded").mockImplementation((s) => net.neverLands(s));

  /** One life of the process: after its death nothing it still waits for comes back, and it writes nothing more. */
  const life = (killAt?: number, off = false) => {
    const self = { dead: false, killIn: Infinity };
    self.killIn = killAt ?? (net.calm || rand() < 0.5 ? Infinity : Math.floor(rand() * 60));
    const dying = () => {
      if (self.dead) throw new Killed();
      if (--self.killIn <= 0) {
        self.dead = true;
        throw new Killed();
      }
    };
    const guard = <T extends object>(target: T, around: (name: string, call: () => unknown, args: unknown[]) => unknown): T =>
      new Proxy(target, {
        get: (t, name) => {
          const v = Reflect.get(t, name, t) as unknown;
          return typeof v === "function" && typeof name === "string" ? (...args: unknown[]) => around(name, () => v.apply(t, args), args) : v;
        },
      });
    const store = guard(app.store, (name, call) => {
      if (self.dead) throw new Killed();
      const writes = /^(update|transition|insert)Execution$|^transaction$/.test(name);
      if (writes) dying();
      const out = call();
      if (writes && name !== "transaction" && !app.store.db.isTransaction) dying();
      return out;
    });
    const never = new Promise<never>(() => {});
    const slow = async (n: number) => {
      for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
      if (self.dead) await never;
    };
    const driver = guard(chain, (name, call, args) => {
      if (!/^(getBalance|quote|buildSwap|buildTransfer|buildSweep|simulate|sign|broadcast|getTxStatus|provesNeverLanded|estimate)/.test(name)) return call();
      if (name === "broadcast") net.leaves(args[0] as SignedTx);
      return (async () => {
        await slow(Math.floor(rand() * 4));
        const out = await call();
        await slow(Math.floor(rand() * 3));
        return out;
      })();
    });
    const chains = guard(app.chains, (name, call) => (name === "get" ? driver : call()));
    const { vault, bus, prices, catalog, config } = app;
    const executor = new Executor({ store, chains, vault, bus, prices, catalog, config: off ? { ...config, parallelLegs: false, sweep: false } : config });
    try {
      executor.recover();
    } catch (err) {
      if (!(err instanceof Killed)) throw err; // killed while it starts: the next life starts over
    }
    return { self, executor };
  };

  let lives = 1;
  if (o.killAt !== undefined) net.calm = true; // only the kill goes wrong
  let now = life(o.killAt);
  const active = () =>
    app.store.listExecutions({ limit: 200, offset: 0 }).items.filter((e) => ["pending", "quoted", "simulated", "signed", "submitted"].includes(e.status));
  const checkAll = async () => {
    const stored = new Set(
      app.store.listExecutions({ limit: 200, offset: 0 }).items.flatMap((e) => app.store.getExecution(e.id)!.txs.map((t) => t.signed.hash)),
    );
    await net.check(stored);
  };
  for (let i = 0; i < 6_000 && active().length > 0; i++) {
    if (i === 250) {
      net.calm = true;
      app.store.updateSettings({ killSwitch: false });
      app.store.setKv(BOOK_KEY, book);
      app.store.updateWallet(wallet.id, { enabled: true });
      if (!app.vault.unlocked) await app.vault.unlock("correct horse battery staple");
    }
    if (!net.calm && o.owner) {
      const r = rand();
      if (r < 0.03) app.store.setKv(BOOK_KEY, app.store.getKv<unknown[]>(BOOK_KEY)?.length ? [] : book);
      else if (r < 0.06) app.store.updateWallet(wallet.id, { enabled: !app.store.getWallet(wallet.id)!.enabled });
      else if (r < 0.09) {
        if (app.vault.unlocked) app.vault.lock();
        else await app.vault.unlock("correct horse battery staple");
      }
    }
    if (!net.calm && rand() < 0.03) app.store.updateSettings({ killSwitch: !app.store.getSettings().killSwitch });
    void now.executor.tick().catch(() => {});
    for (let n = 1 + Math.floor(rand() * 6); n > 0; n--) await new Promise((r) => setImmediate(r));
    await checkAll();
    await net.advance(rand() * (rand() < 0.1 ? 20_000 : 900));
    if (now.self.dead) {
      now = life(undefined, o.offLater);
      lives++;
    }
  }
  await now.executor.drain(1_000);
  expect(net.problems.slice(0, 3)).toEqual([]);
  expect(active().map((e) => [e.kind, e.status, e.error])).toEqual([]);

  // What the chain says was spent, what the pot still holds and what came in are the same money.
  const landed = [...net.txs.values()].filter((t) => t.landed && !net.reverted.has(t.signed.hash));
  const spent = landed.filter((t) => t.payload.type === "swap").reduce((s, t) => s + BigInt(t.payload.amountIn!), 0n);
  const pot = app.store.openCredits(strategy.id).reduce((s, c) => s + (c.asset === mUSD ? BigInt(c.amount) : 0n), 0n);
  expect(spent + pot).toBe(deposit);
  // Each token was bought once at most, and everything bought either went on or is still on the wallet, its transfer reverted.
  const rows = app.store.listExecutions({ limit: 200, offset: 0 }).items;
  for (const token of tokens) {
    const [cold, own] = await Promise.all([COLD, wallet.address].map((w) => app.chains.mock.getBalance(w, token)));
    const buy = rows.find((e) => e.kind === "auto_buy" && e.assetOut === token && e.status === "confirmed");
    expect(cold! + own!).toBe(BigInt(buy?.actualOut ?? 0));
    const sent = rows.find((e) => e.kind === "forward" && e.assetIn === token);
    if (buy) expect(sent).toBeDefined();
    expect(own).toBe(sent?.status === "confirmed" || !buy ? 0n : BigInt(buy.actualOut!));
  }
  return { peak: net.peak, widest: net.widest, lives, spent };
}

/** A strategy that buys all `tokens` for each deposit and forwards them. */
async function batchStrategy(walletId: string, tokens: string[]): Promise<Strategy> {
  const basket = await post<{ id: string }>("/api/baskets", {
    name: "Chaos",
    chain: "mock",
    items: tokens.map((token) => ({ token, weightBps: 10_000 / tokens.length })),
  });
  return post<Strategy>("/api/strategies", {
    name: "Chaos",
    enabled: true,
    walletId,
    percentBps: 10_000,
    triggerAssets: [mUSD],
    allocation: { mode: "basket", basketId: basket.id },
    maxAssetsPerBuy: "all",
    destination: { mode: "forward", address: COLD, delivery: "forward" },
  });
}

describe("parallel legs under random interleavings", () => {
  const seeds = Array.from({ length: Number(process.env.CHAOS_SEEDS ?? 16) }, (_, i) => i + 1);
  /** Seen over all seeds: the runs do what they are about. */
  const seen = { peak: 0, widest: 0, lives: 0 };
  const note = (r: { peak: number; widest: number; lives: number }) => {
    seen.peak = Math.max(seen.peak, r.peak);
    seen.widest = Math.max(seen.widest, r.widest);
    seen.lives = Math.max(seen.lives, r.lives);
  };
  // 69: one of the few that have four buys in the network at once.
  it.each([...seeds, 69])(
    "seed %i: the money adds up and nothing is signed twice",
    async (seed) => {
      note(await run(seed, { legs: [4, 5, 8, 10][seed % 4]!, short: seed % 5 === 0 }));
    },
    60_000,
  );
  it.each(seeds)(
    "seed %i, forwards sharing transactions: the same, and each token leaves once",
    async (seed) => {
      note(await run(seed + 100, { legs: [4, 8, 10][seed % 3]!, short: seed % 7 === 0, sweep: true, oneByOne: seed % 4 === 0 }));
    },
    60_000,
  );
  // Seed 5 froze: signed and unsent buys, and an older one on a short wallet that waited for them (wallet-work.ts).
  it.each([1, 2, 5, 10])(
    "seed %i, restarted with both settings off: it still ends",
    async (seed) => {
      await run(seed + 5000, { legs: [4, 8, 10][seed % 3]!, short: seed % 5 === 0, sweep: true, offLater: true });
    },
    60_000,
  );
  it.each([1, 2, 7])(
    "seed %i, while the owner locks the vault, disables the wallet and edits the address book: the same",
    async (seed) => {
      await run(seed + 1000, { legs: [4, 8, 10][seed % 3]!, short: seed % 7 === 0, sweep: true, owner: true });
    },
    60_000,
  );
  // The process may die before or after each write of the batch, its buys and their shared transfer.
  const KILLS = 180;
  it.each(Array.from({ length: KILLS }, (_, i) => i + 1))(
    "killed at write %i of a batch: it ends as if nothing happened",
    async (killAt) => {
      const { lives } = await run(500, { legs: 4, sweep: true, killAt });
      // The last ones find the batch already done: every write before them had its turn.
      if (killAt === KILLS) expect(lives).toBe(1);
      if (killAt < 100) expect(lives).toBe(2);
    },
    60_000,
  );
  it("the runs above had four buys and six tokens in flight, and were killed", () => {
    expect(seen).toMatchObject({ peak: 4, widest: 6 });
    expect(seen.lives).toBeGreaterThan(2);
  });
});
