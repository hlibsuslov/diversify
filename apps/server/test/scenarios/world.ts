import "../cheap-kdf.ts";
import "../no-pacing.ts";
import {
  BRIDGE_TRANSITIONS,
  DEFAULT_CROSS_CHAIN,
  LANE_RUNNABLE,
  laneCoinAddress,
  laneRoutes,
  relayRouteParts,
  type LaneGasNow,
  type BasketItem,
  type BridgeState,
  type ChainKey,
  type Strategy,
} from "@diversify/shared";
import { rmSync } from "node:fs";
import { vi } from "vitest";
import type { RelayMove } from "../../src/chains/relay/contracts.ts";
import type { ChainDriver } from "../../src/chains/types.ts";
import { listBridgeOps, transitionBridgeOp } from "../../src/db/bridge-store.ts";
import type { ExecutionRow, WalletRow } from "../../src/db/store.ts";
import { followRouteGas } from "../../src/engine/lane-route-gas.ts";
import { LaneFunder } from "../../src/engine/lane-funder.ts";
import { planDeposit } from "../../src/engine/planner.ts";
import { reconcile } from "../../src/engine/reconcile.ts";
import { approveLanes } from "../lanes/funder-rig.ts";
import { PASSWORD } from "../vault/helpers.ts";
import { bootLanes, depositOf, deriveWallet, makeBasket, makeStrategy, seedToken, stable, withSeed, type LaneRig } from "../lanes/rig.ts";

/**
 * Relay's answers are made up here, so they can't pass the real checks (a recomputed order id, a decoded Solana transaction). A quote
 * marked as the scenario's is priced by the route model instead and held to the owner's limit; any other quote goes to the real
 * checks. The checks themselves are tested against recorded quotes in test/relay and test/lanes/bridge-lane.test.ts.
 */
vi.mock("../../src/chains/relay/checks.ts", async (original) => {
  const real = await original<typeof import("../../src/chains/relay/checks.ts")>();
  return {
    ...real,
    verifyRelayQuote: async (quote: unknown, asked: Parameters<typeof real.verifyRelayQuote>[1]) => {
      const mine = (quote as { scenario?: ScenarioQuote }).scenario;
      return mine ? scenarioVerdict(mine, asked) : real.verifyRelayQuote(quote as never, asked);
    },
  };
});

// For the tests here: importing the rig before this file would load Relay's checks before the mock above.
export { seedToken };

interface ScenarioQuote {
  requestId: string;
  usd: number;
  /** What the provider keeps, USD. */
  keepsUsd: number;
  destDecimals: number;
  deadline: number;
}

function scenarioVerdict(q: ScenarioQuote, asked: { maxFeePct: number; ownGasUsd: number }) {
  const costUsd = q.keepsUsd + asked.ownGasUsd;
  const costPct = (costUsd / q.usd) * 100;
  if (costPct > asked.maxFeePct)
    return {
      ok: false as const,
      code: "fee_over_limit" as const,
      reason: `The move would cost ${costPct.toFixed(2)}%, over the limit of ${asked.maxFeePct}%`,
      costUsd,
      costPct,
    };
  const out = BigInt(Math.floor((q.usd - q.keepsUsd) * 1e6)) * 10n ** BigInt(q.destDecimals - 6);
  return {
    ok: true as const,
    requestId: q.requestId,
    orderId: `0x${"0".repeat(64)}` as const,
    steps: [],
    quotedOut: out,
    minimumOut: (out * 9_970n) / 10_000n,
    orderDeadline: q.deadline,
    originGasUsd: null,
    networkFeeUsd: asked.ownGasUsd,
    costUsd,
    costPct,
    networkFeeRoomUsd: (asked.maxFeePct / 100) * q.usd - q.keepsUsd,
  };
}

/**
 * One strategy whose basket sits on Solana, BNB Smart Chain and Ethereum, with the real planner, scheduler, executor and lane funder
 * over stubbed chains. The money is real money to the engine (test money pays no fees and skips the size rules, so it would show
 * nothing), bought on paper: the scheduler plans as it does live, and the executor fills at the quote instead of signing.
 *
 * Moves between chains: the funder decides as it does live (its gates, netting, the smallest transfer, ADR 0016's "would it buy"),
 * asks the provider below for a quote, and stores the transfer. The world then stands in for the bridge stepper, the chain and Relay:
 * after the route's time it credits the arrival, once, at the quoted output. The stepper itself (signatures, refunds, restarts) is
 * tested where it can sign: test/lanes/bridge-lane.test.ts. Nothing here is signed or sent.
 *
 * The chains charge what the repository's own documents measured:
 *
 * | chain | one swap | source |
 * |---|---|---|
 * | Solana | $0.000864 | docs/FEES.md ("Solana at economy") |
 * | BNB Smart Chain | $0.006085 | ADR 0016 (the incident of 2026-12-22: a smallest buy of $0.61 at 1%) |
 * | Ethereum | $0.0288, an approval $0.0072 | docs/design/evm-small-buys.md (0.1 gwei, ETH at $1,440, 2026-12-11) |
 * | a move | the route model of packages/shared/src/lane-routes.ts at the stub's network fees | Relay's price list and the fees of both sides, quotes read 2026-12-24 (docs/CHAIN_LANES.md) |
 *
 * A token is $10 with 18 decimals on every chain; USDT and USDC are $1 (6 decimals, 18 on BNB Smart Chain) and hold their peg.
 */

export type Chain3 = "solana" | "bsc" | "ethereum";
export type Coin = "USDT" | "USDC";
export const CHAINS3: Chain3[] = ["solana", "bsc", "ethereum"];

export const COIN_USD: Record<Chain3, number> = { solana: 58, bsc: 440, ethereum: 1_440 };
const COIN_DECIMALS: Record<Chain3, number> = { solana: 9, bsc: 18, ethereum: 18 };
/** One swap's network fee, USD (sources above). */
export const SWAP_FEE_USD: Record<Chain3, number> = { solana: 0.000864, bsc: 0.006085, ethereum: 0.0288 };
const APPROVAL_FEE_USD: Record<Chain3, number> = { solana: 0, bsc: 0, ethereum: 0.0072 };
/** Sending a token: 65k gas against a swap's 200k on EVM (docs/design/evm-small-buys.md), $0.000288 on Solana (docs/FEES.md). */
const SEND_FEE_USD: Record<Chain3, number> = { solana: 0.000288, bsc: 0.001978, ethereum: 0.00936 };
/** What the source chain charges for one move: the deposit into Relay's contract (a token send) and, on Ethereum, its approval. */
export const MOVE_GAS_USD: Record<Chain3, number> = { solana: 0.000288, bsc: 0.001978, ethereum: 0.01656 };
/** The same fees as the route model takes them (engine/lane-route-gas.ts): the stub's Relay is priced on the chains the engine reads. */
const STUB_GAS: LaneGasNow = Object.fromEntries(CHAINS3.map((c) => [c, { sendUsd: SEND_FEE_USD[c], originUsd: MOVE_GAS_USD[c] }]));
const STABLE_DECIMALS: Record<Chain3, number> = { solana: 6, bsc: 18, ethereum: 6 };
/** Transactions one lane transfer signs on its source chain (docs/CHAIN_LANES.md, the measured table: an approval and a deposit on EVM). */
export const MOVE_TXS: Record<Chain3, number> = { solana: 1, bsc: 2, ethereum: 2 };

// Base58 letters that differ by more than case, and are large enough for 43 of them to be 32 bytes: a basket holds a token once whatever its case (BasketInput, "Each token once").
const LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ";
const address = (chain: Chain3, i: number): string =>
  chain === "solana"
    ? LETTERS[i % LETTERS.length]!.repeat(42) + LETTERS[Math.floor(i / LETTERS.length)]!
    : `0x${(chain === "bsc" ? "b" : "e").repeat(8)}${i.toString(16).padStart(32, "0")}`;

export const units = (chain: Chain3, usd: number): bigint => BigInt(Math.round(usd * 1e6)) * 10n ** BigInt(STABLE_DECIMALS[chain] - 6);
/** Base units of a stablecoin on any chain as 1e-18 dollars: the one unit every chain's money adds up in, exactly. */
export const wei = (chain: ChainKey, amount: bigint | string): bigint => BigInt(amount) * 10n ** BigInt(18 - STABLE_DECIMALS[chain as Chain3]);
export const usdOf = (w: bigint): number => Number(w) / 1e18;

export interface BasketShape {
  /** Tokens of the basket; they are dealt to the chains by `mix`. */
  tokens: number;
  /** equal: the same weight each. skewed: weight ~ 1 / rank (the first token of 55 has 22%, the last 0.4%). */
  weights: "equal" | "skewed";
  /** Share of the tokens per chain, parts of ten. Default: five Solana, three BNB Smart Chain, two Ethereum. */
  mix?: Record<Chain3, number>;
}

export interface WorldOptions extends BasketShape {
  moves: boolean;
  schedule: Record<string, unknown>;
  /** Fields of the strategy over the defaults below. */
  over?: Record<string, unknown>;
  crossChain?: Partial<typeof DEFAULT_CROSS_CHAIN>;
  /** Trading mode of the engine; the money is simulated either way. */
  start?: string;
}

/** The basket's items, dealt to the chains by the mix; every basket is saved through the API, as an owner's is. */
export function basketItems(shape: BasketShape): (BasketItem & { chain: Chain3 })[] {
  const mix = shape.mix ?? { solana: 5, bsc: 3, ethereum: 2 };
  // Dealt in turns of ten, so every chain has light and heavy tokens of a skewed basket alike.
  const deal: Chain3[] = CHAINS3.flatMap((c) => Array<Chain3>(mix[c]).fill(c));
  const order = [0, 5, 8, 1, 6, 2, 9, 7, 3, 4].map((i) => deal[i]!).filter(Boolean);
  const count: Record<Chain3, number> = { solana: 0, bsc: 0, ethereum: 0 };
  const raw = Array.from({ length: shape.tokens }, (_, i) => (shape.weights === "equal" ? 1 : 1 / (i + 1)));
  const total = raw.reduce((a, b) => a + b, 0);
  const bps = raw.map((r) => Math.max(1, Math.floor((r / total) * 10_000)));
  bps[0]! += 10_000 - bps.reduce((a, b) => a + b, 0);
  return bps.map((weightBps, i) => {
    const chain = order[i % order.length]!;
    return { token: address(chain, count[chain]++), weightBps, chain };
  });
}

export interface Bought {
  chain: Chain3;
  token: string;
  usd: number;
}

export interface Report {
  depositedUsd: number;
  boughtUsd: number;
  /** Buys confirmed, per chain. */
  buys: Record<Chain3, number>;
  /** Tokens of the basket bought at least once. */
  tokensBought: number;
  /** Transfers between chains that arrived, and what they cost: what left less what arrived, and the source chain's network fee. */
  transfers: number;
  moveCostUsd: number;
  /** Network fees of the buys at the stub's prices. */
  buyFeeUsd: number;
  /** Transactions a live engine would sign for the same: one per buy, one or two per move. */
  txs: number;
  /** Every cost as a share of what was deposited, percent. */
  feePct: number;
  /** In a lane's pot, free or kept for a token. */
  potUsd: number;
  /** Owed to another lane, still where it landed. */
  owedUsd: number;
  inTransitUsd: number;
  /** Simulated seconds from the deposit to the last buy it led to; null when nothing was bought. */
  seconds: number | null;
  /** Why what is left waits: wait codes of pots and of owed money, with the count of each. */
  waits: Record<string, number>;
  /** The largest distance of a token's share of what was bought from its weight, percentage points. */
  maxDriftPp: number;
}

/** The provider between the chains: what it quotes, and whether it answers at all. A test changes it while the world runs. */
export interface Provider {
  /** Throws for every quote. */
  down: boolean;
  /** Its cost against the measured model: 1 is the model, 3 a price three times it. */
  costTimes: number;
  /** Seconds a transfer takes to arrive beyond the route's own time. */
  extraSec: number;
  /** Quotes it was asked for. */
  asked: { from: ChainKey; to: ChainKey; usd: number; at: number }[];
}

export interface World {
  /** The app as it runs now: another one after `restart`. */
  readonly rig: LaneRig;
  strategy: Strategy;
  items: (BasketItem & { chain: Chain3 })[];
  wallets: Record<Chain3, WalletRow>;
  readonly funder: LaneFunder;
  provider: Provider;
  /** What a swap costs in price, basis points, per chain; a test may change it. */
  impactBps: Record<Chain3, number>;
  /** Chains whose node answers nothing. */
  down: Set<Chain3>;
  /** Quotes the chains' drivers were asked for. */
  quotes: Record<Chain3, number>;
  deposit(on: Chain3, coin: Coin, usd: number, opts?: { simulated?: boolean }): string;
  /** One round: the funder, arrivals, the scheduler, the executor; then the clock moves 5 s. */
  round(): Promise<void>;
  /** Rounds until nothing changes any more (a transfer under way is waited for). Returns the rounds it took. */
  settle(maxRounds?: number): Promise<number>;
  /** Moves the clock. */
  wait(ms: number): void;
  /** The strategy's state as the panel reads it with live trading on (on paper every owed sum says only "live trading is off"). */
  state(): Promise<Strategy["state"]>;
  report(): Promise<Report>;
  check(): Promise<void>;
  /** The process ends and starts again on the same data: nothing in memory survives, and the vault is unlocked anew. */
  restart(): Promise<void>;
  close(): Promise<void>;
}

const START = "2026-12-21T15:00:00Z"; // a Monday, the US session open
/** Every transfer of a run, however long: the list answers 200 unless told. */
const EVERY = 1_000_000;
/** What the source chain takes to confirm a deposit before the solver is paid: about 2.5 minutes on Ethereum (docs/CHAIN_LANES.md, phase 4). */
const CONFIRM_SEC: Record<Chain3, number> = { solana: 0, bsc: 0, ethereum: 150 };
const ENDED = ["confirmed", "failed", "skipped", "cancelled"];
const DELIVERY: BridgeState[] = ["SOURCE_SUBMITTED", "SOURCE_CONFIRMED", "BRIDGE_PENDING", "DESTINATION_RECEIVED", "SETTLED", "DELIVERED"];
const coinOf = (chain: ChainKey, asset: string): Coin => (laneCoinAddress(chain, "USDT") === asset ? "USDT" : "USDC");

export async function world(o: WorldOptions): Promise<World> {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(o.start ?? START));
  let rig = await bootLanes();
  let store = rig.app.store;
  store.db.exec("PRAGMA synchronous = OFF"); // nothing here outlives the run
  const items = basketItems(o);
  items.forEach((i, n) => seedToken(rig.app, i.chain, i.token, `${i.chain.slice(0, 1).toUpperCase()}${n}`, 18));
  await withSeed(rig);
  const home = await deriveWallet(rig, "solana");
  const input = items.map((i) => (i.chain === "solana" ? { token: i.token, weightBps: i.weightBps } : i));
  const basket = await makeBasket(rig, "solana", input);
  const strategy = await makeStrategy(rig, home.id, basket.id, {
    maxAssetsPerBuy: "auto",
    schedule: o.schedule,
    laneTransfers: o.moves,
    ...o.over,
  });

  const impactBps: Record<Chain3, number> = { solana: 5, bsc: 5, ethereum: 5 };
  const down = new Set<Chain3>();
  const quotes: Record<Chain3, number> = { solana: 0, bsc: 0, ethereum: 0 };
  const native = (chain: Chain3, usd: number) => BigInt(Math.round((usd / COIN_USD[chain]) * 10 ** COIN_DECIMALS[chain]));
  const alive = (chain: Chain3) => {
    if (down.has(chain)) throw new Error(`${chain}: the node does not answer`);
  };
  const driver = (chain: Chain3) =>
    ({
      kind: chain === "solana" ? "solana" : "evm",
      getBalance: async () => (alive(chain), 10n ** 30n),
      estimateSwapFee: async () => (alive(chain), native(chain, SWAP_FEE_USD[chain])),
      estimateDeliveryFee: async () => (alive(chain), native(chain, SEND_FEE_USD[chain])),
      ...(chain === "solana" ? {} : { estimateApprovalFee: async () => (alive(chain), native(chain, APPROVAL_FEE_USD[chain])) }),
      isValidAddress: (a: string) => (chain === "solana" ? a.length >= 32 && a.length <= 44 : /^0x[0-9a-fA-F]{40}$/.test(a)),
      addressFromSecret: (k: Uint8Array) => real(chain).addressFromSecret(k),
      quote: async (q: { assetIn: string; assetOut: string; amountIn: bigint }) => {
        alive(chain);
        quotes[chain]++;
        // A token is $10 with 18 decimals: a dollar of the coin is 1e17 of it.
        const out = (wei(chain, q.amountIn) * BigInt(10_000 - impactBps[chain])) / 100_000n;
        return {
          dex: ({ ethereum: "uniswap-v3", bsc: "pancake-v3", solana: "jupiter" } as const)[chain],
          assetIn: q.assetIn,
          assetOut: q.assetOut,
          amountIn: q.amountIn,
          expectedOut: out,
          minOut: (out * 99n) / 100n,
          priceImpactBps: impactBps[chain],
          route: `${chain} stub`,
          liquidityUsd: 1_000_000,
          gasEstimate: null,
          payload: {},
          quotedAt: Date.now(),
        };
      },
      buildSwap: async () => (alive(chain), [{ label: "swap", payload: {} }]),
      simulate: async () => (alive(chain), { ok: true, error: null, fee: native(chain, SWAP_FEE_USD[chain]), amountOut: null }),
    }) as unknown as ChainDriver;
  let real = rig.app.chains.get.bind(rig.app.chains);
  const drivers = { solana: driver("solana"), bsc: driver("bsc"), ethereum: driver("ethereum") };
  /** The stubs and the funder, on the app as it is now: once at the start, and again after a restart. */
  const install = () => {
    real = rig.app.chains.get.bind(rig.app.chains);
    vi.spyOn(rig.app.chains, "get").mockImplementation((chain) => drivers[chain as Chain3] ?? real(chain));
    vi.spyOn(rig.app.prices, "limitGoodUntil").mockReturnValue(Number.POSITIVE_INFINITY);
    vi.spyOn(rig.app.prices, "limitValueUsd").mockImplementation((chain, asset, amount) => rig.app.prices.valueUsd(chain, asset, amount));
    vi.spyOn(rig.app.prices, "valueUsd").mockImplementation(async (chain, asset, amount) => {
      const c = chain as Chain3;
      if (asset === "native") return (Number(amount) / 10 ** COIN_DECIMALS[c]) * COIN_USD[c];
      const coin = laneCoinAddress(chain, "USDC") === asset || laneCoinAddress(chain, "USDT") === asset;
      return coin ? Number(amount) / 10 ** STABLE_DECIMALS[c] : (Number(amount) / 1e18) * 10;
    });
    // USDT and USDC hold their peg, read a second ago: what one lane owes in one cancels what it is owed in the other (ADR 0028).
    vi.spyOn(rig.app.prices, "pegPrice").mockImplementation(async () => ({ usd: 1, readAt: Date.now() - 1_000 }));
    // The route model reads the stubs' network fees from here on, not what the chains answered before they were stubbed.
    followRouteGas(rig.app.chains, rig.app.prices);
    funder = new LaneFunder({
      store,
      prices: rig.app.prices,
      chains: rig.app.chains,
      scheduler: rig.app.scheduler,
      vault: rig.app.vault,
      bus: rig.app.bus,
      config: { allowLive: true },
      relay: { quote },
    });
  };
  let funder!: LaneFunder;
  const routes = laneRoutes(() => true, LANE_RUNNABLE, { gas: STUB_GAS });
  const provider: Provider = { down: false, costTimes: 1, extraSec: 0, asked: [] };
  const arrivals = new Map<string, number>();
  const quote = async (m: RelayMove) => {
    const usd = usdOf(wei(m.originChain, m.amount));
    provider.asked.push({ from: m.originChain, to: m.destChain, usd, at: Date.now() });
    if (provider.down) throw new Error("Relay does not answer");
    const from = { chain: m.originChain, coin: coinOf(m.originChain, m.originCurrency) };
    const to = { chain: m.destChain, coin: coinOf(m.destChain, m.destCurrency) };
    const route = routes.find(
      (r) => r.provider === "relay" && r.from.chain === from.chain && r.from.coin === from.coin && r.to.chain === to.chain && r.to.coin === to.coin,
    );
    if (!route) throw new Error(`no route ${from.chain} ${from.coin} to ${to.chain} ${to.coin}`);
    // What Relay keeps: its flat fee, the fill's network fee and its share. The origin's network fee is the wallet's own, and the
    // funder counts it by itself.
    const parts = relayRouteParts(from, to, { gas: STUB_GAS })!;
    const keepsUsd = (parts.flatUsd + parts.destinationUsd + (usd * route.bps) / 10_000) * provider.costTimes;
    const requestId = `0x${provider.asked.length.toString(16).padStart(64, "0")}`;
    arrivals.set(requestId, route.timeSec + CONFIRM_SEC[m.originChain as Chain3]);
    const scenario: ScenarioQuote = {
      requestId,
      usd,
      keepsUsd,
      destDecimals: STABLE_DECIMALS[m.destChain as Chain3],
      deadline: Math.floor(Date.now() / 1000) + 3_600,
    };
    // Two steps where the chain has an approval, as Relay answers: the funder counts the approval's fee by it (gasUsdOf).
    const steps = m.originChain === "solana" ? [{ id: "deposit" }] : [{ id: "approve" }, { id: "deposit" }];
    return { quote: { scenario, steps } as never, api: "v3" as const, receivedAtMs: Date.now(), sunset: null };
  };

  install();
  store.updateSettings({
    crossChain: { ...DEFAULT_CROSS_CHAIN, maxInTransitUsd: 100_000, dailyTransferUsd: 100_000, ...o.crossChain },
    tradingMode: "live",
  });
  // As after the owner's one approval of the strategy's lanes (ADR 0005).
  approveLanes(store, strategy.id);
  store.updateSettings({ tradingMode: "paper" });

  const fresh = store.getStrategy(strategy.id)!;
  // A basket whose mix leaves a chain out has no lane there: its wallet is never asked for.
  const laneWallet = (chain: Chain3) => store.getWallet(store.lanesOf(fresh).find((l) => l.chain === chain)?.walletId ?? "")!;
  const wallets = { solana: laneWallet("solana"), bsc: laneWallet("bsc"), ethereum: laneWallet("ethereum") };
  const deposited: { at: number; id: string }[] = [];

  const executions = (): ExecutionRow[] =>
    (store.db.prepare("SELECT id FROM executions WHERE strategy_id = ? ORDER BY rowid").all(strategy.id) as { id: string }[]).map(
      (r) => store.getExecution(r.id)!,
    );
  const fingerprint = () =>
    JSON.stringify(
      store.db
        .prepare(
          "SELECT (SELECT COUNT(*) FROM credits WHERE batch_id IS NULL) open, (SELECT COUNT(*) FROM credits) credits, (SELECT COUNT(*) FROM executions WHERE status = 'confirmed') done, (SELECT COUNT(*) FROM executions) all_, (SELECT COUNT(*) FROM bridge_ops) ops, (SELECT COUNT(*) FROM bridge_ops WHERE state = 'DELIVERED') arrived",
        )
        .get(),
    );
  const underWay = () => listBridgeOps(store, { states: ["APPROVED"] }).filter((op) => op.kind === "lane" && op.mode === "live");
  const dueAt = (op: { createdAt: string; plan: { lane?: { quote: { requestId: string } } | null } }) =>
    Date.parse(op.createdAt) + ((arrivals.get(op.plan.lane?.quote.requestId ?? "") ?? 0) + provider.extraSec) * 1000;
  /** The bridge stepper, the chain and Relay in one: a transfer whose time has come arrives, credited once at the quoted output. */
  const deliver = () => {
    if (store.getSettings().killSwitch) return; // nothing is signed under the emergency stop
    for (const op of underWay()) {
      if (dueAt(op) > Date.now()) continue;
      const paid = op.plan.lane!.quote.outAmount;
      store.transaction(() => {
        let from: BridgeState = "APPROVED";
        for (const state of DELIVERY) {
          if (!BRIDGE_TRANSITIONS[from].includes(state)) throw new Error(`no step ${from} to ${state}`);
          if (
            !transitionBridgeOp(store, op.id, [from], {
              state,
              ...(state === "DELIVERED" ? { receivedAmount: paid, note: "Arrived (the scenario's chain)" } : {}),
            })
          )
            throw new Error(`transfer ${op.id} was not ${from}`);
          from = state;
        }
        store.addCredit({
          strategyId: strategy.id,
          walletId: op.destWalletId,
          depositId: null,
          asset: op.destAsset,
          amount: paid,
          simulated: false,
          transferredFrom: op.id,
          note: `lane:${op.id}`,
        });
      });
    }
  };

  const w: World = {
    get rig() {
      return rig;
    },
    get funder() {
      return funder;
    },
    strategy,
    items,
    wallets,
    provider,
    impactBps,
    down,
    quotes,
    deposit(on, coin, usd, opts = {}) {
      const wallet = wallets[on];
      const d = depositOf(rig.app, wallet, stable(on, coin), units(on, usd), { simulated: opts.simulated ?? false, usdValue: usd });
      planDeposit(store, wallet, d);
      deposited.push({ at: Date.now(), id: d.id });
      return d.id;
    },
    wait(ms) {
      vi.setSystemTime(Date.now() + ms);
    },
    async round() {
      // Moving real money is a live decision (on paper it waits, ADR 0005); the buys are filled on paper.
      store.updateSettings({ tradingMode: "live" });
      await funder.tick().catch(() => []);
      store.updateSettings({ tradingMode: "paper" });
      deliver();
      await rig.app.scheduler.tick();
      await rig.app.executor.tick();
      w.wait(5_000);
    },
    async settle(maxRounds = 60) {
      let quiet = 0;
      for (let round = 1; round <= maxRounds; round++) {
        const before = fingerprint();
        await w.round();
        quiet = fingerprint() === before ? quiet + 1 : 0;
        if (quiet < 2) continue;
        const next = store.getSettings().killSwitch ? Number.POSITIVE_INFINITY : Math.min(...underWay().map(dueAt));
        if (!Number.isFinite(next)) return round;
        if (next > Date.now()) vi.setSystemTime(next);
        quiet = 0;
      }
      return maxRounds;
    },
    async state() {
      store.updateSettings({ tradingMode: "live" });
      const res = await rig.call<Strategy>("GET", `/api/strategies/${strategy.id}`);
      store.updateSettings({ tradingMode: "paper" });
      if (res.status !== 200) throw new Error(`state: ${res.status} ${JSON.stringify(res.body)}`);
      return res.body.state;
    },
    async report() {
      const done = executions().filter((e) => e.status === "confirmed" && e.assetOut !== null && e.kind !== "forward");
      const buys: Record<Chain3, number> = { solana: 0, bsc: 0, ethereum: 0 };
      const perToken = new Map<string, number>();
      let boughtWei = 0n;
      let buyFeeUsd = 0;
      let last = 0;
      for (const e of done) {
        const chain = e.chain as Chain3;
        buys[chain]++;
        boughtWei += wei(chain, e.amountIn);
        perToken.set(`${chain}:${e.assetOut}`, (perToken.get(`${chain}:${e.assetOut}`) ?? 0) + usdOf(wei(chain, e.amountIn)));
        buyFeeUsd += SWAP_FEE_USD[chain];
        last = Math.max(last, Date.parse(e.updatedAt));
      }
      const ops = listBridgeOps(store, { limit: EVERY }).filter((op) => op.kind === "lane" && op.state === "DELIVERED");
      let moveCost = 0n;
      let moveGasUsd = 0;
      let txs = done.length;
      for (const op of ops) {
        const arrival = store.db.prepare("SELECT amount FROM credits WHERE transferred_from = ?").get(op.id) as { amount: string } | undefined;
        if (!arrival) continue;
        moveCost += wei(op.sourceChain, op.amount) - wei(op.destChain, arrival.amount);
        const source = op.sourceChain as Chain3;
        moveGasUsd += MOVE_GAS_USD[source];
        txs += MOVE_TXS[source];
      }
      const open = store.openCredits(strategy.id);
      const sum = (list: typeof open) => list.reduce((n, c) => n + wei(store.getWallet(c.walletId)!.chain, c.amount), 0n);
      const owed = open.filter((c) => c.reservedForLane && c.reservedForLane !== "cash" && !String(c.reservedForLane).startsWith("released:"));
      const cashOpen = open.filter((c) => c.reservedForLane === "cash");
      const pot = open.filter((c) => !owed.includes(c) && !cashOpen.includes(c));
      const state = await w.state();
      const waits: Record<string, number> = {};
      const note = (code: string | undefined | null) => {
        if (code) waits[code] = (waits[code] ?? 0) + 1;
      };
      for (const lane of state.lanes) {
        if ((lane.potUsd ?? 0) > 0) note(lane.potWait ? `pot:${lane.potWait.code}` : "pot:told");
        for (const owes of lane.owed) note(owes.wait ? `owed:${owes.wait.code}` : "owed:told");
      }
      const depositedUsd = deposited.reduce((n, d) => n + (store.getDeposit(d.id)?.usdValue ?? 0), 0);
      const boughtUsd = usdOf(boughtWei);
      const drift = items.map((i) => Math.abs(((perToken.get(`${i.chain}:${i.token}`) ?? 0) / (boughtUsd || 1)) * 100 - i.weightBps / 100));
      const first = deposited[0]?.at ?? 0;
      const moveCostUsd = usdOf(moveCost) + moveGasUsd;
      return {
        depositedUsd,
        boughtUsd,
        buys,
        tokensBought: perToken.size,
        transfers: ops.length,
        moveCostUsd,
        buyFeeUsd,
        txs,
        feePct: depositedUsd > 0 ? ((moveCostUsd + buyFeeUsd) / depositedUsd) * 100 : 0,
        potUsd: usdOf(sum(pot)),
        owedUsd: usdOf(sum(owed)),
        inTransitUsd: underWay().reduce((n, op) => n + usdOf(wei(op.sourceChain, op.amount)), 0),
        seconds: done.length > 0 ? Math.max(0, Math.round((last - first) / 1000)) : null,
        waits,
        maxDriftPp: Math.max(...drift),
      };
    },
    check: () =>
      checkInvariants(
        w,
        deposited.map((d) => d.id),
      ),
    async restart() {
      const dir = rig.dir;
      vi.restoreAllMocks();
      await rig.server.close();
      rig.app.stop();
      rig = await bootLanes(undefined, dir);
      store = rig.app.store;
      const unlocked = await rig.call("POST", "/api/vault/unlock", { password: PASSWORD });
      if (unlocked.status !== 200) throw new Error(`unlock: ${unlocked.status}`);
      install();
    },
    async close() {
      const dir = rig.dir;
      vi.restoreAllMocks();
      await rig.server.close();
      rig.app.stop();
      rmSync(dir, { recursive: true, force: true });
      vi.useRealTimers();
    },
  };
  return w;
}

/**
 * What must hold after any sequence of deposits, moves and buys. Throws with every broken rule.
 *
 * 1. Money is conserved to the base unit: what was deposited is, exactly, what open credits hold (pot, owed, cash), what buys took,
 *    what was kept as cash, and what moves cost. Nothing is in two of them.
 * 2. No credit is spent twice: a batch's buys take at most the credits it consumed, per coin.
 * 3. No buy pays a network fee over the strategy's limit.
 * 4. Whatever still waits says why.
 * 5. The engine's own books agree (the reconciliation the panel runs).
 */
export async function checkInvariants(w: World, depositIds: string[]): Promise<void> {
  const store = w.rig.app.store;
  const id = w.strategy.id;
  const broken: string[] = [];
  const chainOf = (walletId: string) => store.getWallet(walletId)!.chain;
  const credits = store.db
    .prepare(
      "SELECT id, wallet_id, asset, amount, batch_id, deposit_id, reserved_for_lane lane, transferred_from moved, source_execution_id src FROM credits WHERE strategy_id = ?",
    )
    .all(id) as {
    id: string;
    wallet_id: string;
    asset: string;
    amount: string;
    batch_id: string | null;
    deposit_id: string | null;
    lane: string | null;
    moved: string | null;
    src: string | null;
  }[];

  // 1a. Every deposit is credited in full, once.
  let depositedWei = 0n;
  for (const d of depositIds.map((x) => store.getDeposit(x)!)) {
    const parts = credits.filter((c) => c.deposit_id === d.id && c.src === null);
    const sum = parts.reduce((n, c) => n + BigInt(c.amount), 0n);
    if (sum !== BigInt(d.amount)) broken.push(`deposit ${d.id}: ${d.amount} deposited, ${sum} credited`);
    depositedWei += wei(d.chain, d.amount);
  }

  // 1b. Where every unit is now.
  const open = credits.filter((c) => c.batch_id === null).reduce((n, c) => n + wei(chainOf(c.wallet_id), c.amount), 0n);
  const ops = listBridgeOps(store, { limit: EVERY }).filter((op) => op.kind === "lane");
  let moveCost = 0n;
  let inTransit = 0n;
  for (const op of ops) {
    const taken = credits.filter((c) => c.batch_id === `lane:${op.id}`);
    const sum = taken.reduce((n, c) => n + BigInt(c.amount), 0n);
    const arrival = credits.filter((c) => c.moved === op.id);
    if (arrival.length > 1) broken.push(`transfer ${op.id} was credited ${arrival.length} times`);
    if (["FAILED", "CANCELLED"].includes(op.state)) {
      if (taken.length > 0) broken.push(`transfer ${op.id} ended ${op.state} and still holds ${taken.length} credits`);
      continue;
    }
    if (sum !== BigInt(op.amount)) broken.push(`transfer ${op.id}: moves ${op.amount}, took credits of ${sum}`);
    if (arrival[0]) moveCost += wei(op.sourceChain, op.amount) - wei(op.destChain, arrival[0].amount);
    else inTransit += wei(op.sourceChain, op.amount);
  }
  const executions = (store.db.prepare("SELECT id FROM executions WHERE strategy_id = ?").all(id) as { id: string }[]).map((r) => store.getExecution(r.id)!);
  const swaps = executions.filter((e) => e.assetOut !== null && e.kind !== "forward" && !e.parentId);
  const spent = swaps.filter((e) => e.status === "confirmed").reduce((n, e) => n + wei(e.chain, e.amountIn), 0n);
  const underway = swaps.filter((e) => !ENDED.includes(e.status)).reduce((n, e) => n + wei(e.chain, e.amountIn), 0n);
  const batchOf = new Set(swaps.map((e) => e.batchId));
  // Credits a batch consumed that bought nothing: cash kept where it landed, dust set aside, or money given back as a new credit.
  const quiet = credits.filter((c) => c.batch_id !== null && !c.batch_id.startsWith("lane:") && !batchOf.has(c.batch_id));
  const kept = quiet.reduce((n, c) => n + wei(chainOf(c.wallet_id), c.amount), 0n);
  const returned = credits.filter((c) => c.src !== null).reduce((n, c) => n + wei(chainOf(c.wallet_id), c.amount), 0n);
  // A buy that ended without buying gives its money back as a credit of its own (open again, or spent by a later batch).
  const failed = swaps.filter((e) => e.status !== "confirmed" && ENDED.includes(e.status)).reduce((n, e) => n + wei(e.chain, e.amountIn), 0n);
  const left = depositedWei - open - spent - underway - kept - moveCost - inTransit - (failed - returned);
  // What a batch consumed and no buy of it took (a share rounded away) must not exist: splitAmount gives the remainder to the last leg.
  const consumedByBuying = credits.filter((c) => c.batch_id !== null && batchOf.has(c.batch_id)).reduce((n, c) => n + wei(chainOf(c.wallet_id), c.amount), 0n);
  const taken = swaps.reduce((n, e) => n + wei(e.chain, e.amountIn), 0n);
  if (left !== 0n)
    broken.push(
      `money: ${depositedWei} deposited; open ${open}, bought ${spent}, underway ${underway}, kept ${kept}, moves cost ${moveCost}, in transit ${inTransit}, failed ${failed}, returned ${returned}; ${left} unaccounted (batches consumed ${consumedByBuying}, their buys took ${taken})`,
    );

  // 2. A batch's buys take no more than the batch consumed, per wallet and coin.
  const consumed = new Map<string, bigint>();
  for (const c of credits) if (c.batch_id) consumed.set(`${c.batch_id}:${c.asset}`, (consumed.get(`${c.batch_id}:${c.asset}`) ?? 0n) + BigInt(c.amount));
  const used = new Map<string, bigint>();
  for (const e of swaps) used.set(`${e.batchId}:${e.assetIn}`, (used.get(`${e.batchId}:${e.assetIn}`) ?? 0n) + BigInt(e.amountIn));
  for (const [key, amount] of used)
    if (amount > (consumed.get(key) ?? 0n)) broken.push(`batch ${key}: buys take ${amount}, credits give ${consumed.get(key) ?? 0n}`);

  // 3. The fee limit, each buy on its own (the strategies here use the "individual" policy).
  const s = store.getStrategy(id)!;
  for (const e of swaps.filter((x) => x.status === "confirmed")) {
    const usd = usdOf(wei(e.chain, e.amountIn));
    const pct = (SWAP_FEE_USD[e.chain as Chain3] / usd) * 100;
    if (pct > s.maxFeePct * 1.0001) broken.push(`buy ${e.id} on ${e.chain}: $${usd.toFixed(4)} pays ${pct.toFixed(2)}% in fees, over ${s.maxFeePct}%`);
  }

  // 4. What waits says why.
  const state = await w.state();
  for (const lane of state.lanes) {
    const stopped = store.getSettings().killSwitch; // the emergency stop is the reason, and the strategy's state names none
    if ((lane.potUsd ?? 0) > 0.000001 && !lane.potWait && !state.waitingReason && !stopped)
      broken.push(`${lane.chain}: $${lane.potUsd} in the pot and no reason given`);
    for (const owes of lane.owed) if (!owes.reason && !owes.wait) broken.push(`${lane.chain}: money owed and no reason given`);
  }

  // 5. The books.
  const books = await reconcile(store);
  if (!books.balanced)
    broken.push(`the books do not balance: ${JSON.stringify(books.strategies.flatMap((x) => x.assets).filter((a) => a.unexplained !== "0"))}`);

  if (broken.length > 0) throw new Error(`Invariants broken:\n- ${broken.join("\n- ")}`);
}
