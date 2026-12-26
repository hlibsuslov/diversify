import { readFileSync } from "node:fs";
import { applyProviderSettings } from "./engine/providers.ts";
import { AvailabilityChecks } from "./engine/availability-checks.ts";
import { AssetHealth } from "./engine/asset-health.ts";
import { Operations } from "./engine/operations.ts";
import { MAINNET_CHAINS, setExplorerOverrides, type LoopHealth, type ProviderStatus } from "@diversify/shared";
import { Auth } from "./api/auth.ts";
import { PasswordGate } from "./api/password-gate.ts";
import { ChainRegistry } from "./chains/registry.ts";
import type { Config } from "./config.ts";
import { dbPath } from "./db/data-files.ts";
import { closeDb, openDb } from "./db/db.ts";
import { runMaintenance } from "./db/maintenance.ts";
import { Store } from "./db/store.ts";
import { EventBus } from "./db/events.ts";
import { MeasureBudget } from "./engine/liquidity-budget.ts";
import { BASKETS_EVERY_MS, LiquidityWatch, type LiquidityWatchDeps } from "./engine/liquidity-watch.ts";
import { BridgeEngine } from "./engine/bridge.ts";
import { CctpAdapter, type BridgeAdapter } from "./engine/bridge-cctp.ts";
import { RelayBridgeAdapter } from "./engine/bridge-relay.ts";
import { RelayClient } from "./chains/relay/client.ts";
import { BooksWatch } from "./engine/books.ts";
import { LaneFunder } from "./engine/lane-funder.ts";
import { followRouteGas } from "./engine/lane-route-gas.ts";
import { signedFreeOf } from "./engine/residuals.ts";
import { DEFAULT_FEE_LEVEL, Executor } from "./engine/executor.ts";
import { RentReclaimer } from "./engine/rent-reclaim.ts";
import { DepositWatch } from "./engine/deposit-watch.ts";
import type { Pulse } from "./engine/loop.ts";
import { DepositMonitor } from "./engine/monitor.ts";
import { PriceService } from "./engine/prices.ts";
import { MARKET_TICK_MS, MarketDataService } from "./market/service.ts";
import { Readiness } from "./engine/readiness.ts";
import { BatchScheduler } from "./engine/scheduler.ts";
import { resumePickUps } from "./engine/switch-on.ts";
import { selfCheck } from "./engine/self-check.ts";
import { assessTradability, buysDue } from "./engine/tradability.ts";
import { TelegramBot } from "./notify/telegram.ts";
import { TokenCatalog } from "./tokens/catalog.ts";
import { Vault, type VaultHeader } from "./vault/vault.ts";

export interface App {
  config: Config;
  store: Store;
  bus: EventBus;
  vault: Vault;
  chains: ChainRegistry;
  catalog: TokenCatalog;
  prices: PriceService;
  market: MarketDataService;
  monitor: DepositMonitor;
  executor: Executor;
  scheduler: BatchScheduler;
  /** Bridge operations (cross-chain USDC): stepped only while the owner's flag is on, see engine/bridge.ts. */
  bridge: BridgeEngine;
  bridgeAdapter: BridgeAdapter;
  /** Moves a strategy's money between its own chains by Relay under the owner's policy (engine/lane-funder.ts). */
  books: BooksWatch;
  laneFunder: LaneFunder;
  /** Closes the wallets' own empty Solana token accounts while the owner's setting is on (ADR 0026). */
  reclaimer: RentReclaimer;
  /** The Relay client the adapter and the funder share; a key saved in the panel is handed to it at once (engine/key-providers.ts). */
  relay: RelayClient;
  readiness: Readiness;
  auth: Auth;
  /** Every check of the master password made by the API goes through it. */
  passwords: PasswordGate;
  /** Owner reports and emergency controls over Telegram; polls only once configured. */
  telegram: TelegramBot;
  autoUnlocked: boolean;
  /** Long tasks (quoting many tokens) run in the background, read by id. */
  operations: Operations;
  /** Measures liquidity by itself: a queue of tokens quoted one at a time behind real buys (engine/liquidity-watch.ts). */
  liquidity: LiquidityWatch;
  /** The checks a person starts by asking about one token (engine/availability-checks.ts). */
  checks: AvailabilityChecks;
  /** Health of the outside providers the engine depends on: reference prices, RPC endpoints. */
  providerStatus(): ProviderStatus[];
  /** Whether each background loop still goes round (engine/loop.ts). */
  loops(): LoopHealth[];
  /** Starts background loops (monitor, executor, market data). Tests drive them manually instead. */
  start(): Promise<void>;
  /** Stops the loops and waits (up to the grace period) for scans and trade steps in progress; call before stop() on shutdown. */
  drain(timeoutMs?: number): Promise<void>;
  stop(): void;
}

/** Ranks barely move: an on-demand run (started now and then) refreshes them weekly, not at nearly every start. */
const ON_DEMAND_RANKS_TTL_MS = 7 * 24 * 3_600_000;
/** In on-demand mode the heavy token downloads wait for the catch-up; if that never finishes they start anyway after this. */
const DEFERRED_SYNC_MAX_WAIT_MS = 10 * 60_000;
/** The first refresh of the baskets' liquidity waits for the engine to settle. */
const FIRST_BASKET_LIQUIDITY_MS = 2 * 60_000;

/** The hourly database upkeep; a failure is logged and the next hour tries again. */
function upkeep(store: Store, config: Config, bus: EventBus): void {
  try {
    const removed = runMaintenance(store, config);
    if (removed > 0) console.log(`[maintenance] removed ${removed} old events`);
  } catch (err) {
    bus.log("warn", "maintenance", `Database upkeep failed: ${(err as Error).message}`);
  }
}

/** What quotes tokens to know them, not to buy: the background queue and the checks a person asks for, on one budget. */
function measuring(
  { store, chains, catalog, bus, config }: Pick<App, "store" | "chains" | "catalog" | "bus" | "config">,
  over: Partial<LiquidityWatchDeps> = {},
): Pick<App, "liquidity" | "checks"> {
  const budget = new MeasureBudget(store, { jupiterKeyed: () => Boolean(config.jupiterApiKey) });
  const liquidity = new LiquidityWatch({
    store,
    chainEnabled: (chain) => chains.enabled(chain),
    assess: (i) => assessTradability({ store, chains, catalog }, i),
    buysDue: () => buysDue(store),
    budget,
    refreshMarket: (chain, address) => catalog.refreshMarket(chain, [address]),
    log: (message, data) => bus.log("warn", "liquidity.watch", message, data),
    ...over,
  });
  return { liquidity, checks: new AvailabilityChecks({ store, chains, catalog, budget }) };
}

export async function createApp(config: Config, opts: { dbPath?: string; liquidity?: Partial<LiquidityWatchDeps> } = {}): Promise<App> {
  const store = new Store(openDb(opts.dbPath ?? dbPath(config.dataDir)));
  // The owner's own block explorers apply to every link the server builds (Telegram messages).
  setExplorerOverrides(store.getSettings().sources.explorers);
  const bus = new EventBus(store);
  const vault = new Vault(store.getKv<VaultHeader>("vault"));
  vault.bindStore(store);
  // Provider settings entered in the panel fill in what the environment left unset (engine/providers.ts).
  config = applyProviderSettings(config, store);
  const chains = new ChainRegistry(config, store, (level, type, message, data) => bus.log(level, type, message, data ?? null));
  const catalog = new TokenCatalog(store, chains, bus, {
    coingecko: { apiKey: config.coingeckoApiKey },
    pyth: { apiKey: config.pythApiKey, ...(config.pythUrl ? { baseUrl: config.pythUrl } : {}) },
    ...(config.mode === "on_demand" && { ranksTtlMs: ON_DEMAND_RANKS_TTL_MS }),
  });
  const prices = followRouteGas(chains, new PriceService(catalog));
  const market = new MarketDataService({
    store,
    bus,
    chainEnabled: (c) => chains.enabled(c),
    refreshDex: (chain, addresses, onError, lists) => catalog.refreshMarket(chain, addresses, { background: true, onError, lists }),
    coingecko: { apiKey: config.coingeckoApiKey },
    secContact: config.secContact,
    // An on-demand run (started now and then to catch up) refreshes what is in use or looked at, not the whole catalog.
    sweepCatalog: config.mode === "always",
  });
  const credited = () => [scheduler, laneFunder].forEach((loop) => loop.wake());
  const monitor = new DepositMonitor({
    store,
    chains,
    bus,
    prices,
    catalog,
    pollMs: config.pollMs,
    pollIdleMs: config.pollIdleMs,
    onCredited: credited,
    onHeld: (walletId) => bridge.arrivalSeen(walletId),
  });
  const depositWatch = new DepositWatch({ store, chains, monitor });
  const readiness = new Readiness({ store, monitor, mode: config.mode });
  const health = new AssetHealth(store);
  const executor = new Executor({ store, chains, vault, bus, prices, catalog, config, health });
  // A buy is signed on the simulator always, on a real chain only in live mode: then a locked vault means it can't be.
  const cantSign = (chain: string) => !vault.unlocked && (chain === "mock" || (config.allowLive && store.getSettings().tradingMode === "live"));
  const scheduler = new BatchScheduler({ store, chains, bus, prices, catalog, health, cantSign, onPlanned: () => executor.wake() });
  const auth = new Auth(store, config);
  const bridgeAdapter = new CctpAdapter({ chains });
  // The key is optional and only ever sent as Relay's header: it is not logged or stored anywhere.
  const relay = new RelayClient({ ...(config.relayApiKey ? { apiKey: config.relayApiKey } : {}) });
  const bridge = new BridgeEngine({
    store,
    chains,
    vault,
    bus,
    config,
    adapter: bridgeAdapter,
    adapters: [new RelayBridgeAdapter({ store, chains, client: relay, prices })],
    // `app` is assigned below; the callback only runs once a bridge is planned.
    // Unclamped: a bridge adds its own claim back to it, and an over-claimed wallet must stay short (never signs with pots' money).
    freeBalance: (w, asset) => signedFreeOf(app, w, asset),
    executor,
    onCredited: credited,
    onAwaited: (chain) => monitor.boost(chain),
    onNeverLanded: () => laneFunder.wake(),
  });
  executor.walletsHeldByOthers = () => bridge.walletsHeld();

  let autoUnlocked = false;
  if (config.masterPasswordFile && vault.initialized) {
    try {
      await vault.unlock(readFileSync(config.masterPasswordFile, "utf8").trim());
      autoUnlocked = true;
    } catch (err) {
      bus.log("error", "vault", `Auto-unlock from DIVERSIFY_MASTER_PASSWORD_FILE failed: ${(err as Error).message}`);
    }
  }

  // Live mode can only persist while the operator allows it in the environment.
  if (!config.allowLive && store.getSettings().tradingMode === "live") {
    store.updateSettings({ tradingMode: "paper" });
    bus.log("warn", "settings", "Trading mode reset to paper: DIVERSIFY_ALLOW_LIVE is not set");
  }

  const { liquidity, checks } = measuring({ store, chains, catalog, bus, config }, opts.liquidity);

  const laneFunder = new LaneFunder({ store, chains, prices, vault, bus, config, relay, scheduler, onStarted: () => void bridge.tick() });
  const reclaimer = new RentReclaimer({ store, chains, vault, bus, config, feeLevel: DEFAULT_FEE_LEVEL, onQueued: () => executor.wake() });

  const books = new BooksWatch({ store, chains, executor, bridge, bus, vault, cantSign, scans: () => monitor.scanHealth() });

  const timers: NodeJS.Timeout[] = [];
  const app: App = {
    config,
    store,
    bus,
    vault,
    chains,
    catalog,
    prices,
    market,
    monitor,
    executor,
    scheduler,
    bridge,
    bridgeAdapter,
    laneFunder,
    reclaimer,
    books,
    relay,
    readiness,
    auth,
    passwords: new PasswordGate(),
    autoUnlocked,
    providerStatus: () => [...catalog.references.status(), ...chains.providerStatus(), ...catalog.sources()],
    loops: () => {
      const now = Date.now();
      const age = (at: number | null) => (at === null ? null : Math.max(0, Math.round((now - at) / 1000)));
      const of = (loop: string, p: Pulse): LoopHealth => ({ loop, lastTickAgeSec: age(p.lastTickAt), oldestStepSec: age(p.openSince) });
      return [
        of("scheduler", scheduler.pulse()),
        of("executor", executor.pulse()),
        of("bridge", bridge.pulse()),
        of("lane_funder", laneFunder.pulse()),
        ...monitor.pulses().map((p) => of(`deposits:${p.chain}`, p)),
      ];
    },
    operations: new Operations(store),
    liquidity,
    checks,
    telegram: new TelegramBot({
      config,
      store,
      bus,
      vault,
      chains,
      prices,
      scheduler,
      monitor,
      cantSign,
      books: () => books.last(),
    }),
    async start() {
      const startedAt = Date.now();
      const syncTokens = () => void catalog.bootstrap().catch((err) => bus.log("warn", "tokens", `Token bootstrap failed: ${(err as Error).message}`));
      // Token lists download in the background; the API and the engine don't wait for them. An on-demand run first
      // catches up with the chains (the work it was started for) and only then spends bandwidth on token lists.
      if (config.mode === "always") syncTokens();
      monitor.start();
      depositWatch.start();
      executor.start();
      scheduler.start();
      void resumePickUps(app).catch((err) => bus.log("warn", "strategies", `Earlier deposits not picked up: ${(err as Error).message}`));
      bridge.start();
      laneFunder.start();
      books.start();
      readiness.markStarted();
      let reported = false;
      const watchReady = setInterval(() => {
        const waited = Date.now() - startedAt;
        if (!reported && readiness.report().ready) {
          reported = true;
          bus.log("info", "engine.ready", `Caught up with the chains in ${(waited / 1000).toFixed(1)} s`, { mode: config.mode });
          if (config.mode === "on_demand") syncTokens();
        } else if (!reported && config.mode === "on_demand" && waited > DEFERRED_SYNC_MAX_WAIT_MS) {
          reported = true;
          syncTokens();
        }
        if (reported) clearInterval(watchReady);
      }, 1000);
      timers.push(watchReady);
      timers.push(setInterval(() => void market.tick(), MARKET_TICK_MS));
      // Runs daily in effect: syncRanks skips until the last success is a day old (a week in on-demand mode), or a failed try's pause ends.
      timers.push(setInterval(() => void catalog.syncRanks(), 60_000));
      timers.push(setInterval(() => void catalog.refreshStocks(), 3600_000));
      timers.push(setInterval(() => void catalog.refreshFunds(), 3600_000));
      timers.push(setInterval(() => catalog.checkSources(), 3600_000));
      const known = () =>
        void selfCheck({ store, chains, prices, liquidity, bus }).catch((err) =>
          bus.log("warn", "selfcheck", `The daily check of known assets stopped: ${(err as Error).message}`),
        );
      if (config.mode === "always" && MAINNET_CHAINS.some((c) => chains.enabled(c))) timers.push(setInterval(known, 3600_000));
      // Every 5 min it checks whether the 30-min sweep is due; ranked tokens exist only after the first rank sync.
      timers.push(setInterval(() => void market.sweepCoinGecko(), 5 * 60_000));
      const maintain = () => upkeep(store, config, bus);
      // Every wallet is read at most once a day (engine/rent-reclaim.ts); the hourly look only finds which one is due.
      timers.push(setInterval(() => void reclaimer.tick(), 3600_000));
      maintain();
      timers.push(setInterval(maintain, 3600_000));
      // Check-on-view measures in any mode. The baskets' refresh is background work: an on-demand run (started now and then to
      // catch up) only measures the tokens of a batch that is near (ADR 0007).
      liquidity.start();
      const baskets = () => liquidity.queueBaskets({ dueOnly: config.mode !== "always" });
      timers.push(setTimeout(baskets, FIRST_BASKET_LIQUIDITY_MS));
      timers.push(setInterval(baskets, BASKETS_EVERY_MS));
      app.telegram.start();
    },
    async drain(timeoutMs = config.shutdownGraceSec * 1000) {
      app.telegram.stop();
      liquidity.stop();
      market.stop();
      monitor.stop();
      depositWatch.stop();
      executor.stop();
      scheduler.stop();
      bridge.stop();
      laneFunder.stop();
      books.stop();
      for (const t of timers) clearInterval(t);
      await Promise.all([
        monitor.drain(timeoutMs),
        executor.drain(timeoutMs),
        scheduler.drain(timeoutMs),
        bridge.drain(timeoutMs),
        laneFunder.drain(timeoutMs),
        books.drain(timeoutMs),
      ]);
    },
    stop() {
      app.telegram.stop();
      liquidity.stop();
      market.stop();
      monitor.stop();
      depositWatch.stop();
      executor.stop();
      scheduler.stop();
      bridge.stop();
      laneFunder.stop();
      books.stop();
      for (const t of timers) clearInterval(t);
      // Scan positions kept in memory go to the database, then the WAL is folded into the main file.
      try {
        monitor.flushCursors();
      } catch {
        // The database may already be closed (a second stop).
      }
      vault.lock();
      closeDb(store.db);
    },
  };
  return app;
}
