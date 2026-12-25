import { DEFAULT_CROSS_CHAIN, laneCoinAddress, type ChainKey, type Strategy } from "@diversify/shared";
import { vi } from "vitest";
import type { WalletRow } from "../../src/db/store.ts";
import { planDeposit } from "../../src/engine/planner.ts";
import { reconcile } from "../../src/engine/reconcile.ts";
import { approveLanes } from "./funder-rig.ts";
import {
  bootLanes,
  deriveWallet,
  depositOf,
  makeBasket,
  makeStrategy,
  seedToken,
  stable,
  stubLaneChains,
  stubLaneQuotes,
  withSeed,
  type LaneRig,
} from "./rig.ts";

/** The owner's main case: one strategy whose basket sits on Solana and BNB Smart Chain, funded with a few dollars on either. */
export interface DirectWorld {
  rig: LaneRig;
  strategy: Strategy;
  sol: WalletRow;
  bnb: WalletRow;
  /** The third lane, when the world was asked for one (`ethBps`). */
  eth: WalletRow | null;
  /** Ids of Solana wallets no strategy uses. */
  spare: string[];
  /** A confirmed deposit of `usd` on one of the two wallets, planned as the monitor plans it. */
  deposit(on: "sol" | "bnb" | "eth", usd: number, opts?: { coin?: "USDT" | "USDC"; simulated?: boolean; percentBps?: number }): string;
}

const DECIMALS: Partial<Record<ChainKey, number>> = { bsc: 18 };
export const units = (chain: ChainKey, usd: number): bigint => BigInt(Math.round(usd * 1e6)) * 10n ** BigInt((DECIMALS[chain] ?? 6) - 6);

const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
export const solToken = (i: number): string => BASE58[i + 10]!.repeat(43);
export const bnbToken = (i: number): string => `0x${(i + 1).toString(16).repeat(40).slice(0, 40)}`;
export const ethToken = (i: number): string => `0xe${(i + 1).toString(16).repeat(40).slice(0, 39)}`;

const even = (total: number, n: number): number[] => Array.from({ length: n }, (_, i) => Math.floor(total / n) + (i < total % n ? 1 : 0));

export async function directWorld(
  o: {
    solBps?: number;
    bnbBps?: number;
    ethBps?: number;
    cashBps?: number;
    solTokens?: number;
    bnbTokens?: number;
    on?: boolean;
    over?: Record<string, unknown>;
  } = {},
): Promise<DirectWorld> {
  const { solBps = 7_000, bnbBps = 3_000, ethBps = 0, cashBps = 0, solTokens = 8, bnbTokens = 3, on = true } = o;
  const rig = await bootLanes();
  const items: { token: string; weightBps: number; chain?: ChainKey }[] = [];
  if (solBps > 0)
    even(solBps, solTokens).forEach((weightBps, i) => {
      seedToken(rig.app, "solana", solToken(i), `SOL${i}`, 6);
      items.push({ token: solToken(i), weightBps });
    });
  even(bnbBps, bnbTokens).forEach((weightBps, i) => {
    seedToken(rig.app, "bsc", bnbToken(i), `BNB${i}`);
    items.push({ token: bnbToken(i), weightBps, chain: "bsc" });
  });
  if (ethBps > 0) {
    seedToken(rig.app, "ethereum", ethToken(0), "ETH0");
    items.push({ token: ethToken(0), weightBps: ethBps, chain: "ethereum" });
  }
  if (cashBps > 0) items.push({ token: "cash", weightBps: cashBps });
  await withSeed(rig);
  const home = await deriveWallet(rig, "solana");
  // For tests that create another strategy: once the chains are stubbed no address can be derived.
  const spare = [await deriveWallet(rig, "solana", "Spare 1"), await deriveWallet(rig, "solana", "Spare 2")].map((x) => x.id);
  const basket = await makeBasket(rig, "solana", items);
  const strategy = await makeStrategy(rig, home.id, basket.id, { maxAssetsPerBuy: "auto", ...o.over });
  stubLaneChains(rig.app);
  stubLaneQuotes(rig.app, { solana: true });
  // The coins' real decimals: BNB Smart Chain's stablecoins have 18, Solana's 6. Every other token is $10.
  vi.spyOn(rig.app.prices, "valueUsd").mockImplementation(async (chain, asset, amount) => {
    if (asset === "native") return (Number(amount) / (chain === "solana" ? 1e9 : 1e18)) * (chain === "solana" ? 58 : 440);
    const coin = laneCoinAddress(chain, "USDC") === asset || laneCoinAddress(chain, "USDT") === asset;
    return coin ? Number(amount) / 10 ** (DECIMALS[chain] ?? 6) : (Number(amount) / 1e18) * 10;
  });
  const store = rig.app.store;
  store.updateSettings({ crossChain: { ...DEFAULT_CROSS_CHAIN, maxInTransitUsd: 10_000, dailyTransferUsd: 10_000 }, tradingMode: "live" });
  store.setLaneTransfers(strategy.id, on);
  approveLanes(store, strategy.id);
  const sol = store.getWallet(home.id)!;
  const bnb = store.getWallet(strategy.lanes.find((l) => l.chain === "bsc")!.walletId)!;
  const ethLane = strategy.lanes.find((l) => l.chain === "ethereum");
  const eth = ethLane ? store.getWallet(ethLane.walletId)! : null;
  return {
    rig,
    strategy,
    sol,
    bnb,
    eth,
    spare,
    deposit(where, usd, opts = {}) {
      const wallet = where === "sol" ? sol : where === "bnb" ? bnb : eth!;
      const d = depositOf(rig.app, wallet, stable(wallet.chain, opts.coin ?? "USDT"), units(wallet.chain, usd), { simulated: opts.simulated ?? false });
      planDeposit(store, wallet, d);
      return d.id;
    },
  };
}

/** Open credits as [chain of the wallet, amount, reservation as stored], oldest first. */
export function creditLines(w: DirectWorld): [string, string, string | null][] {
  return (
    w.rig.app.store.db
      .prepare(
        "SELECT w.chain, c.amount, c.reserved_for_lane r FROM credits c JOIN wallets w ON w.id = c.wallet_id WHERE c.strategy_id = ? AND c.batch_id IS NULL ORDER BY c.rowid",
      )
      .all(w.strategy.id) as { chain: string; amount: string; r: string | null }[]
  ).map((c) => [c.chain, c.amount, c.r]);
}

/** What is set aside for another lane right now: must be nothing while the strategy's switch is off. */
export const reservedElsewhere = (w: DirectWorld) =>
  w.rig.app.store.openCredits(w.strategy.id).filter((c) => c.reservedForLane !== null && c.reservedForLane !== "cash");

/** Every credit of the strategy per wallet and coin, taken or not: only a deposit (or a transfer's arrival) may change it. */
export function creditTotals(w: DirectWorld): Record<string, bigint> {
  const out: Record<string, bigint> = {};
  for (const c of w.rig.app.store.db.prepare("SELECT wallet_id, asset, amount FROM credits WHERE strategy_id = ?").all(w.strategy.id) as {
    wallet_id: string;
    asset: string;
    amount: string;
  }[])
    out[`${c.wallet_id}:${c.asset}`] = (out[`${c.wallet_id}:${c.asset}`] ?? 0n) + BigInt(c.amount);
  return out;
}

/** Whether the books agree, the way the books check reads them, with what doesn't add up. */
export async function booksOf(w: DirectWorld) {
  const report = await reconcile(w.rig.app.store);
  return { balanced: report.balanced, unexplained: report.strategies.flatMap((s) => s.assets.map((a) => a.unexplained)).filter((u) => u !== "0") };
}
