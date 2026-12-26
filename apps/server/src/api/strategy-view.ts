import {
  CASH,
  CHAINS,
  type ChainKey,
  laneCoinAddress,
  lanePaths,
  NATIVE,
  planOwed,
  smallestTransferUsd,
  type Strategy,
  StableCoin,
  type TopUp,
  type LaneOwed,
  type StrategyState,
  waitRecord,
} from "@diversify/shared";
import type { App } from "../app.ts";
import type { StrategyRow } from "../db/store.ts";
import { overAllocations, topUpFor } from "../engine/planner.ts";
import { laneView } from "../engine/lanes.ts";
import { laneRoutesNow } from "../engine/lane-route-gas.ts";
import { groupWaits, type WaitNote } from "../engine/lane-waits.ts";
import { lifecycleOf } from "../engine/lifecycle.ts";

/** A strategy as every client sees it: its pot, its lanes, what it waits for and the deposit that ends the wait. */

export async function view(app: App, s: StrategyRow): Promise<Strategy> {
  const laneRows = app.store.lanesOf(s);
  // Each credit is on a wallet of a chain: a strategy with lanes has a pot on each, and an asset is priced on its own chain.
  const chainOf = (walletId: string): ChainKey => app.store.walletRecord(walletId)?.chain ?? s.chain;
  const byAsset = new Map<string, { chain: ChainKey; asset: string; amount: bigint }>();
  for (const c of app.store.openCredits(s.id)) {
    const chain = chainOf(c.walletId);
    const k = `${chain}:${c.asset}`;
    const cur = byAsset.get(k) ?? { chain, asset: c.asset, amount: 0n };
    byAsset.set(k, { ...cur, amount: cur.amount + BigInt(c.amount) });
  }
  const pot: StrategyState["pot"] = [];
  let potUsd: number | null = 0;
  for (const { chain, asset: assetId, amount } of byAsset.values()) {
    const usd = await app.prices.valueUsd(chain, assetId, amount).catch(() => null);
    potUsd = usd === null || potUsd === null ? null : potUsd + usd;
    const meta = assetId === NATIVE ? { symbol: CHAINS[chain].nativeSymbol, decimals: CHAINS[chain].nativeDecimals } : app.store.getToken(chain, assetId);
    pot.push({
      asset: assetId,
      symbol: meta?.symbol ?? null,
      decimals: meta?.decimals ?? null,
      amount: amount.toString(),
      usdValue: usd,
      ...(laneRows.length ? { chain } : {}),
    });
  }
  const lanes = laneRows.map((l) => ({ chain: l.chain, walletId: l.walletId, address: app.store.walletRecord(l.walletId)?.address ?? "" }));
  const laneState = laneRows.length
    ? await laneStates(
        app,
        s,
        laneRows.map((l) => l.chain),
      )
    : [];
  const ownWait = laneRows.length || !pot.length ? null : app.scheduler.potWait(s);
  const over = new Map<string, number>();
  if (s.enabled) for (const o of overAllocations(app.store, s)) over.set(o.walletId, Math.max(over.get(o.walletId) ?? 0, o.percentBps));
  return {
    ...s,
    lanes,
    overAllocated: [...over].map(([walletId, percentBps]) => ({ walletId, percentBps })),
    lifecycle: lifecycleOf(app.store, s),
    state: { ...app.scheduler.state(s), pot, potUsd: pot.length ? potUsd : 0, lanes: laneState, topUp: topUpOf(app, s, s.chain, s.walletId, ownWait) },
  };
}

const chainOf = (app: App, walletId: string, s: StrategyRow): ChainKey => app.store.getWallet(walletId)?.chain ?? s.chain;

/** The deposit that ends a pot's wait for its size, in the coin the pot holds most of (one it takes, when it holds none). */
function topUpOf(app: App, s: StrategyRow, chain: ChainKey, walletId: string, note: WaitNote | null): TopUp | null {
  if (!note || note.oneToken || (note.wait.code !== "size" && note.wait.code !== "pot")) return null;
  const { haveUsd, needUsd } = note.wait;
  if (haveUsd === null || needUsd === null) return null;
  const held = (coin: StableCoin): number =>
    app.store
      .openCredits(s.id)
      .filter((c) => c.walletId === walletId && c.reservedForLane === null && !c.simulated && c.asset === laneCoinAddress(chain, coin))
      .reduce((sum, c) => sum + Number(c.amount), 0);
  const coins = [...StableCoin.options].filter((c) => laneCoinAddress(chain, c)).sort((a, b) => held(b) - held(a));
  for (const coin of coins) {
    const topUp = topUpFor(app.store, s, chain, coin, { haveUsd, needUsd });
    if (topUp) return topUp;
  }
  return null;
}

type InTransit = ReturnType<App["store"]["inTransitCredits"]>;

/** Owed to a lane: credits on other lanes' wallets reserved for it, per source chain and coin. */
async function owedToLane(app: App, s: StrategyRow, chain: ChainKey, credits: ReturnType<App["store"]["openCredits"]>): Promise<LaneOwed[]> {
  const owed = new Map<string, LaneOwed>();
  for (const c of credits) {
    if (c.reservedForLane !== chain) continue;
    const from = chainOf(app, c.walletId, s);
    const coin = (["USDT", "USDC"] as const).find((k) => laneCoinAddress(from, k) === c.asset);
    const v = await app.prices.valueUsd(from, c.asset, BigInt(c.amount)).catch(() => null);
    if (!coin || v === null) continue;
    const k = `${from}:${coin}`;
    owed.set(k, { from: { chain: from, coin }, toChain: chain, usd: (owed.get(k)?.usd ?? 0) + v });
  }
  return [...owed.values()];
}

/** Money for a lane that a proposal set aside, waiting for the owner. */
function approvalRow(app: App, s: StrategyRow, chain: ChainKey, waiting: number, proposed: InTransit): StrategyState["lanes"][number]["owed"][number] {
  const first = proposed.find((c) => c.toChain === chain);
  const from = first ? chainOf(app, first.walletId, s) : chain;
  const coin = (["USDT", "USDC"] as const).find((k) => first && laneCoinAddress(from, k) === first.asset) ?? "USDC";
  return {
    from: { chain: from, coin },
    toChain: chain,
    usd: waiting,
    minTransferUsd: waiting,
    reason: "Waits for your approval of its first move",
    wait: waitRecord("approval", { haveUsd: waiting }),
  };
}

/**
 * Per lane: what the lane can spend (its wallet's credits not owed elsewhere, priced on its chain) and what is owed to it from
 * deposits that landed on another chain, each with the amount it would take to move at the owner's limit (the cheapest known
 * route; no route runs yet, so it only says what it would take).
 */
export async function laneStates(app: App, s: StrategyRow, chains: ChainKey[]): Promise<StrategyState["lanes"]> {
  const settings = app.store.getSettings();
  const routes = await laneRoutesNow(app.chains, chains);
  const credits = app.store.openCredits(s.id);
  const moving = app.store.inTransitCredits(s.id);
  // Set aside by a proposal that waits for the owner (ADR 0005): still owed, not moving.
  const proposed = app.store.inTransitCredits(s.id, ["PLANNED"]);
  const waits = await groupWaits(app, s, Date.now());
  const out: StrategyState["lanes"] = [];
  // A sum of credits priced each on its own chain: null when any of them has no price.
  const sum = async (list: { walletId: string; asset: string; amount: string }[]): Promise<number | null> => {
    let total: number | null = 0;
    for (const c of list) {
      const v = await app.prices.valueUsd(chainOf(app, c.walletId, s), c.asset, BigInt(c.amount)).catch(() => null);
      total = v === null || total === null ? null : total + v;
    }
    return total;
  };
  for (const chain of chains) {
    const lane = app.store.lanesOf(s).find((l) => l.chain === chain);
    const usd = await sum(credits.filter((c) => c.walletId === lane?.walletId && c.reservedForLane === null));
    const cashUsd = await sum(credits.filter((c) => c.walletId === lane?.walletId && c.reservedForLane === CASH));
    const inTransitUsd = await sum(moving.filter((c) => c.toChain === chain));
    const owed = await owedToLane(app, s, chain, credits);
    const maxFeePct = settings.crossChain.maxBridgeFeePct;
    const plan = planOwed(owed, routes, maxFeePct, undefined, false);
    const view = lane ? laneView(s, lane) : null;
    // Why each row waits is the funder's own answer (engine/lane-waits.ts); real money's where test money is owed the same way.
    const noteOf = (from: LaneOwed["from"]): WaitNote | null => {
      const asset = laneCoinAddress(from.chain, from.coin);
      const of = waits.filter((x) => x.group.toChain === chain && x.group.asset === asset && chainOf(app, x.group.walletId, s) === from.chain);
      return (of.find((x) => !x.group.simulated) ?? of[0])?.note ?? null;
    };
    const rowNote = (from: LaneOwed["from"]) => {
      const note = noteOf(from);
      return note && { reason: note.reason, wait: note.wait };
    };
    const potEmpty = !credits.some((c) => c.walletId === lane?.walletId && c.reservedForLane === null);
    const waiting = await sum(proposed.filter((c) => c.toChain === chain));
    const potNote = view && !potEmpty && s.lifecycle === "active" ? app.scheduler.potWait(view) : null;
    // Owed money that waits for this pot counts in it already, so it leaves less to send. Nothing is asked for while money is on its way.
    const coming = waits.find((x) => x.group.toChain === chain && !x.group.simulated && x.note.wait.code === "pot")?.note ?? null;
    out.push({
      chain,
      topUp: lane && !inTransitUsd ? topUpOf(app, s, chain, lane.walletId, coming ?? potNote) : null,
      potUsd: usd,
      cashUsd,
      inTransitUsd,
      potWait: !view || potEmpty ? null : s.lifecycle !== "active" ? waitRecord("paused", { haveUsd: usd }) : (potNote?.wait ?? null),
      owed: [
        ...(waiting ? [approvalRow(app, s, chain, waiting, proposed)] : []),
        ...plan.waits.map((w) => ({ ...w, ...rowNote(w.from) })),
        ...plan.transfers.map((t) => ({
          from: t.from,
          toChain: chain,
          usd: t.usd,
          // null means no amount ever moves; this does, so the smallest one (never above what is owed: a cent of rounding at the edge).
          minTransferUsd: Math.min(smallestTransferUsd(lanePaths(routes, t.from, chain), maxFeePct) ?? t.usd, t.usd),
          ...(rowNote(t.from) ?? { reason: "No route this engine can run yet; it stays here", wait: waitRecord("noRoute", { haveUsd: t.usd }) }),
        })),
      ],
    });
  }
  return out;
}
